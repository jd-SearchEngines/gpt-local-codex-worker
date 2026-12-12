import type { WorkerConfig } from './config.js';
import { TaskBusClient, type GitHubIssue } from './github.js';
import { assertRepoReady } from './git.js';
import { loadRepoRegistry, resolveRepo } from './repo-registry.js';
import { applyResearchResult, createResearchState, heartbeat, prepareNext, startResearch } from './research-engine.js';
import { runResearchCodexJob } from './research-codex-runner.js';
import { runRegisteredRddEvaluation, runRegisteredRddExperiment } from './rdd-experiment-executor.js';
import { captureRddCycle } from './rdd-cycle.js';
import { parseResearchJobBody } from './research-parser.js';
import { authorizeResearchJob, validateRecovery } from './research-policy.js';
import { ResearchStore } from './research-store.js';
import type { ResearchJob, ResearchResult, ResearchState } from './types.js';

const ACTIVE = new Set(['READY', 'RUNNING', 'VALIDATING', 'NEXT']);

export class ResearchWorker {
  readonly store: ResearchStore;

  constructor(readonly config: WorkerConfig) {
    this.store = new ResearchStore(config.researchHome);
  }

  async once(): Promise<boolean> {
    await this.store.initialize();
    const release = await this.store.acquireLock();
    try {
      const bus = new TaskBusClient(this.config.taskBusOwner, this.config.taskBusRepo, this.config.githubToken);
      const state = await this.store.readState();
      if (state && ACTIVE.has(state.status)) return this.recoverOrContinue(bus, state);
      const issues = await bus.listReady();
      for (const issue of issues) {
        if (!issue.user || !this.config.allowedAuthors.has(issue.user.login)) continue;
        let parsed: Omit<ResearchJob, 'createdAt'> | undefined;
        try {
          parsed = parseResearchJobBody(issue.body ?? '', {
            timeoutMs: this.config.researchTimeoutMs,
            maxIterations: this.config.researchMaxIterations,
            maxRetries: this.config.researchMaxRetries,
          });
        } catch (error) {
          await this.store.event({ type: 'RESEARCH_REJECTED', issueNumber: issue.number, reason: safe(String(error)) });
          continue;
        }
        if (!parsed) continue;
        const job: ResearchJob = { ...parsed, issueNumber: issue.number, author: issue.user.login, createdAt: new Date().toISOString() };
        try {
          authorizeResearchJob(job, { allowedAuthors: this.config.allowedAuthors, project: this.config.researchProject }, issue.user.login);
        } catch (error) {
          await this.store.event({ type: 'RESEARCH_FILTERED', issueNumber: issue.number, jobId: job.id, reason: safe(String(error)) });
          continue;
        }
        if (await this.store.hasJob(job.id)) {
          await this.store.event({ type: 'RESEARCH_DUPLICATE', issueNumber: issue.number, jobId: job.id, reason: 'job id already exists in independent research state' });
          continue;
        }
        await this.store.event({ type: 'RESEARCH_PLAN', issueNumber: issue.number, jobId: job.id, project: job.project, dryRun: this.config.researchDryRun });
        if (this.config.researchDryRun) {
          console.log(JSON.stringify({ status: 'DRY_RUN', jobId: job.id, issueNumber: issue.number, project: job.project, experimentType: job.experimentType, nextAction: 'Set RESEARCH_DRY_RUN=false only after local review' }));
          return true;
        }
        const initial = createResearchState(job);
        initial.rddCycle = await captureRddCycle(await this.resolveRddPolicyRoot(job.project), undefined, 'START');
        await this.store.jobRecord(job.id, job);
        await this.store.writeState(initial);
        await this.store.event({ type: 'RDD_CYCLE_CHECKPOINT', jobId: job.id, trigger: 'START', status: initial.rddCycle.status, snapshotId: initial.rddCycle.snapshotId });
        await this.execute(bus, issue, initial);
        return true;
      }
      return false;
    } finally {
      await release();
    }
  }

  private async recoverOrContinue(bus: TaskBusClient, state: ResearchState): Promise<boolean> {
    try {
      validateRecovery(state, { allowedAuthors: this.config.allowedAuthors, project: this.config.researchProject });
    } catch (error) {
      await this.store.event({ type: 'RECOVERY_REJECTED', jobId: state.job.id, reason: safe(String(error)) });
      return true;
    }
    if (state.status === 'NEXT') {
      const next = prepareNext(state);
      next.rddCycle = await captureRddCycle(await this.resolveRddPolicyRoot(next.job.project), state.rddCycle, 'NEXT');
      authorizeResearchJob(next.job, { allowedAuthors: this.config.allowedAuthors, project: this.config.researchProject }, next.job.author);
      await this.store.jobRecord(next.job.id, next.job);
      await this.store.writeState(next);
      return this.continueState(bus, next);
    }
    const issueNumber = state.job.issueNumber;
    if (!issueNumber) {
      await this.store.event({ type: 'RECOVERY_REJECTED', jobId: state.job.id, reason: 'RECOVERY_SOURCE_MISSING' });
      return true;
    }
    const issue = await bus.getIssue(issueNumber);
    const parsed = parseResearchJobBody(issue.body ?? '', {
      timeoutMs: this.config.researchTimeoutMs,
      maxIterations: this.config.researchMaxIterations,
      maxRetries: this.config.researchMaxRetries,
    });
    if (!parsed || parsed.id !== state.job.id || parsed.project !== state.job.project || !issue.user || issue.user.login !== state.job.author) {
      await this.store.event({ type: 'RECOVERY_REJECTED', jobId: state.job.id, reason: 'RECOVERY_SOURCE_CHANGED_OR_FILTERED' });
      return true;
    }
    if (state.status === 'VALIDATING') {
      await this.store.event({ type: 'RECOVERY_REJECTED', jobId: state.job.id, reason: 'RECOVERY_VALIDATION_INCOMPLETE' });
      return true;
    }
    if (this.config.researchDryRun) {
      await this.store.event({ type: 'RECOVERY_PLAN', jobId: state.job.id, dryRun: true });
      return true;
    }
    state = { ...state, rddCycle: await captureRddCycle(await this.resolveRddPolicyRoot(state.job.project), state.rddCycle, 'RESUME'), updatedAt: new Date().toISOString() };
    await this.store.writeState(state);
    await this.store.event({ type: 'RDD_CYCLE_CHECKPOINT', jobId: state.job.id, trigger: 'RESUME', status: state.rddCycle?.status, snapshotId: state.rddCycle?.snapshotId, changedSourceIds: state.rddCycle?.changedSourceIds });
    return this.continueState(bus, state, issue);
  }

  private async continueState(bus: TaskBusClient, state: ResearchState, issue?: GitHubIssue): Promise<boolean> {
    if (!issue && state.job.issueNumber) issue = await bus.getIssue(state.job.issueNumber);
    if (!issue) throw new Error('RESEARCH_SOURCE_MISSING');
    await this.execute(bus, issue, state);
    return true;
  }

  private async execute(bus: TaskBusClient, issue: GitHubIssue, initial: ResearchState): Promise<void> {
    let state = initial;
    let repo;
    try {
      const registry = await loadRepoRegistry(this.config.reposFile);
      repo = resolveRepo(registry, state.job.project);
    } catch (error) {
      state = { ...state, status: 'BLOCKED', blockingReason: safe(String(error)), nextAction: 'Fix the local registry or repository policy before retrying', updatedAt: new Date().toISOString() };
      await this.store.writeState(state);
      await this.store.event({ type: 'RESEARCH_BLOCKED', jobId: state.job.id, blockingReason: state.blockingReason });
      await this.report(bus, issue.number, state);
      return;
    }
    while (true) {
      if (state.status === 'READY') {
        const trigger = state.iteration > 1 ? 'NEXT' : state.attempt > 0 ? 'RESUME' : 'START';
        const rddRoot = this.config.rddPolicyRoot ?? repo.researchWorktreePath ?? repo.path;
        state = { ...state, rddCycle: await captureRddCycle(rddRoot, state.rddCycle, trigger), updatedAt: new Date().toISOString() };
        await this.store.writeState(state);
        await this.store.event({ type: 'RDD_CYCLE_CHECKPOINT', jobId: state.job.id, trigger, status: state.rddCycle?.status, snapshotId: state.rddCycle?.snapshotId, changedSourceIds: state.rddCycle?.changedSourceIds });
      }
      if (state.status === 'READY') {
        try {
          if (state.job.experimentType === 'EXPERIMENT' || state.job.experimentType === 'EVALUATION') {
            if (!repo.researchWorktreePath || !repo.researchBranch) throw new Error('RDD_WORKTREE_NOT_CONFIGURED');
            await assertRepoReady({ ...repo, path: repo.researchWorktreePath }, repo.researchBranch);
          } else {
            await assertRepoReady(repo, 'main');
          }
        } catch (error) {
          state = { ...state, status: 'BLOCKED', blockingReason: safe(String(error)), nextAction: 'Review the local worktree safety check before retrying', updatedAt: new Date().toISOString() };
          await this.store.writeState(state);
          await this.store.event({ type: 'RESEARCH_BLOCKED', jobId: state.job.id, blockingReason: state.blockingReason });
          break;
        }
        state = startResearch(state);
        await this.store.writeState(state);
      }
      const onProgress = async (progress: { threadId?: string; eventType: string }) => {
        state = heartbeat(state, new Date().toISOString(), progress.threadId);
        await this.store.writeState(state);
        await this.store.event({ type: 'HEARTBEAT', jobId: state.job.id, eventType: progress.eventType, threadId: state.threadId });
      };
      let result: ResearchResult;
      let threadId = state.threadId;
      if (state.job.experimentType === 'EXPERIMENT') {
        result = await runRegisteredRddExperiment({
          runId: state.job.id,
          repo,
          config: {
            enabled: this.config.rddExecutionEnabled,
            registryPath: this.config.rddRegistryPath,
            pythonExecutable: this.config.rddPythonExecutable,
            timeoutMs: state.job.budget.timeoutMs,
          },
          onProgress: async (eventType) => { await onProgress({ eventType }); },
        });
      } else if (state.job.experimentType === 'EVALUATION') {
        result = await runRegisteredRddEvaluation({
          evaluationId: state.job.id,
          repo,
          config: {
            enabled: this.config.rddExecutionEnabled,
            registryPath: this.config.rddRegistryPath,
            pythonExecutable: this.config.rddPythonExecutable,
            timeoutMs: state.job.budget.timeoutMs,
          },
          onProgress: async (eventType) => { await onProgress({ eventType }); },
        });
      } else {
        try {
          const execution = await runResearchCodexJob({
            job: state.job,
            repoAlias: state.job.project,
            repo,
            store: this.store,
            resumeThreadId: state.threadId,
            model: this.config.model,
            timeoutMs: state.job.budget.timeoutMs,
            rddCycle: state.rddCycle,
            onProgress,
          });
          threadId = execution.threadId;
          result = execution.result;
        } catch (error) {
          result = { status: 'FAILED', goalAchieved: false, evidence: [], blockingReason: safe(String(error)), nextAction: 'Review the local Codex failure before retrying' };
        }
      }
      state = { ...state, threadId, status: 'VALIDATING', updatedAt: new Date().toISOString() };
      await this.store.writeState(state);
      state = applyResearchResult(state, result);
      await this.store.result(state.job.id, { ...result, threadId });
      await this.store.writeState(state);
      await this.store.event({ type: 'RESEARCH_RESULT', jobId: state.job.id, status: state.status, blockingReason: state.blockingReason, nextAction: state.nextAction });
      if (state.status !== 'NEXT' || this.config.researchDryRun) break;
      state = prepareNext(state);
      authorizeResearchJob(state.job, { allowedAuthors: this.config.allowedAuthors, project: this.config.researchProject }, state.job.author);
      await this.store.jobRecord(state.job.id, state.job);
      await this.store.writeState(state);
    }
    await this.report(bus, issue.number, state);
  }

  private async resolveRddPolicyRoot(project: string): Promise<string | undefined> {
    if (this.config.rddPolicyRoot) return this.config.rddPolicyRoot;
    const registry = await loadRepoRegistry(this.config.reposFile);
    const repo = resolveRepo(registry, project);
    return repo.researchWorktreePath ?? repo.path;
  }

  private async report(bus: TaskBusClient, issueNumber: number, state: ResearchState): Promise<void> {
    const summary = [
      '## Research V0',
      '',
      'Status: ' + state.status,
      '',
      'Job: ' + state.job.id,
      '',
      'Reason: ' + safe(state.blockingReason ?? state.nextAction ?? 'structured evidence recorded'),
      '',
      'Artifacts: ' + (state.artifactPaths.length ? state.artifactPaths.map(safe).join(', ') : 'none'),
      '',
      'RDD checkpoint: ' + (state.rddCycle ? `${state.rddCycle.status} (${state.rddCycle.snapshotId})` : 'NOT_CAPTURED'),
      '',
      'Next action: ' + safe(state.nextAction ?? 'none'),
    ].join('\n');
    if (!this.config.researchDryRun) await bus.comment(issueNumber, summary);
  }
}

function safe(value: string): string {
  return value
    .replace(/(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})/g, '[REDACTED_TOKEN]')
    .replace(/\/(?:Users|private\/var|tmp)\/[^\s)\x60]+/g, '[REDACTED_LOCAL_PATH]')
    .slice(0, 4000);
}
