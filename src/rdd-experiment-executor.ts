import { spawn, type ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { ResearchResult, RepoConfig } from './types.js';

const RUN_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const OUTPUT_LIMIT = 64_000;

export type RddExecutorConfig = {
  enabled: boolean;
  registryPath?: string;
  pythonExecutable?: string;
  timeoutMs: number;
  killGraceMs?: number;
};

export type RddProgress = (eventType: string) => Promise<void> | void;
export type SpawnChild = (command: string, args: string[], options: { cwd: string; env: NodeJS.ProcessEnv; shell: false; stdio: ['ignore', 'pipe', 'pipe'] }) => ChildProcess;

/** Dispatch only a locally registered run ID through the fixed AdsAgent Python module. */
export async function runRegisteredRddExperiment(options: {
  runId: string;
  repo: RepoConfig;
  config: RddExecutorConfig;
  onProgress?: RddProgress;
  spawnChild?: SpawnChild;
}): Promise<ResearchResult> {
  const { runId, repo, config } = options;
  if (!config.enabled) return blocked('RDD_EXECUTION_DISABLED', 'Enable the local RDD executor only after reviewing its registry and dedicated worktree');
  if (!RUN_ID.test(runId)) return blocked('RDD_RUN_ID_INVALID', 'Use a locally registered run ID');
  if (!repo.researchWorktreePath || !repo.researchBranch) return blocked('RDD_WORKTREE_NOT_CONFIGURED', 'Register a dedicated clean RDD worktree and fixed branch locally');
  if (!config.registryPath || !path.isAbsolute(config.registryPath)) return blocked('RDD_REGISTRY_NOT_CONFIGURED', 'Configure an absolute local RDD registry path');
  if (!config.pythonExecutable || !path.isAbsolute(config.pythonExecutable)) return blocked('RDD_PYTHON_NOT_CONFIGURED', 'Configure the local MLX Python executable');
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1) return blocked('RDD_TIMEOUT_INVALID', 'Configure a positive local execution timeout');

  try {
    const registry = JSON.parse(await readFile(config.registryPath, 'utf8')) as Record<string, unknown>;
    const registryRepo = typeof registry.repo_root === 'string' ? path.resolve(registry.repo_root) : '';
    const runs = registry.runs && typeof registry.runs === 'object' ? registry.runs as Record<string, unknown> : {};
    if (registry.schema !== 'adsagent.rdd-executor-registry.v1' || registryRepo !== path.resolve(repo.researchWorktreePath) || !Object.hasOwn(runs, runId)) {
      return blocked('RDD_LOCAL_REGISTRY_MISMATCH', 'The local registry must register this run ID and point at the configured clean RDD worktree');
    }
  } catch (error) {
    return blocked('RDD_LOCAL_REGISTRY_INVALID', `Read the local RDD registry and correct its schema or path: ${errorText(error)}`);
  }

  const args = ['-m', 'research.agentic_rl.rdd_executor', '--run-id', runId, '--registry', config.registryPath, '--execute'];
  const spawnChild = options.spawnChild ?? (spawn as unknown as SpawnChild);
  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    HOME: process.env.HOME,
    TMPDIR: process.env.TMPDIR,
    VIRTUAL_ENV: process.env.VIRTUAL_ENV,
    PYTHONPATH: process.env.PYTHONPATH,
    HF_HOME: process.env.HF_HOME,
    HF_HUB_CACHE: process.env.HF_HUB_CACHE,
    TOKENIZERS_PARALLELISM: process.env.TOKENIZERS_PARALLELISM,
    PYTHONUNBUFFERED: '1',
  };
  let child: ChildProcess;
  try {
    child = spawnChild(config.pythonExecutable, args, { cwd: repo.researchWorktreePath, env: safeEnv, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    return failed('RDD_SPAWN_FAILED', errorText(error));
  }

  let stdout = '';
  let stderr = '';
  const append = (prior: string, chunk: Buffer): string => (prior + chunk.toString('utf8')).slice(-OUTPUT_LIMIT);
  child.stdout?.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk); void options.onProgress?.('RDD_STDOUT'); });
  child.stderr?.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk); void options.onProgress?.('RDD_STDERR'); });

  let timedOut = false;
  let timer: NodeJS.Timeout | undefined;
  const exitPromise = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code, signal) => resolve({ code, signal }));
  });
  timer = setTimeout(() => {
    timedOut = true;
    child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, config.killGraceMs ?? 5_000).unref();
  }, config.timeoutMs);

  let exit: { code: number | null; signal: NodeJS.Signals | null };
  try {
    exit = await exitPromise;
  } catch (error) {
    clearTimeout(timer);
    return failed('RDD_CHILD_ERROR', errorText(error));
  }
  clearTimeout(timer);
  if (timedOut) return failed('RDD_TIMEOUT', `Execution exceeded ${config.timeoutMs} ms; stdout_tail=${redact(stdout).slice(-1500)} stderr_tail=${redact(stderr).slice(-1500)}`);
  const payload = parseDispatchResult(stdout);
  if (!payload || payload.schema !== 'adsagent.rdd-dispatch-result.v1' || payload.run_id !== runId) {
    return failed('RDD_RESULT_INVALID', `No valid registered-run result; exit=${exit.code}; stderr_tail=${redact(stderr).slice(-1500)}`);
  }
  if (payload.status !== 'COMPLETED' || exit.code !== 0 || typeof payload.effective_updates !== 'number' || payload.effective_updates < 1 || typeof payload.checkpoint_sha256 !== 'string') {
    return blocked(`RDD_${String(payload.status ?? 'UNKNOWN')}`, `Run ${runId} ended with status ${String(payload.status)}; updates=${String(payload.effective_updates ?? 'unknown')}; exit=${String(exit.code)}. Inspect local checkpoint and metrics before resuming.`);
  }
  return {
    status: 'DONE',
    goalAchieved: true,
    evidence: [{
      kind: 'registered_rdd_execution', verified: true,
      summary: `Registered training run ${runId} completed with ${payload.effective_updates} effective updates; checkpoint sha256=${payload.checkpoint_sha256}. This confirms execution, not capability improvement.`,
      artifactPaths: [],
    }],
    nextGoal: 'Evaluate the checkpoint on the preregistered independent development set',
    nextHypothesis: 'The registered checkpoint improves the targeted capability without violating protected-capability gates',
    nextExperimentType: 'EVALUATION',
  };
}

/** Paired, public-dev-only evaluation handoff for a completed registered run. */
export async function runRegisteredRddEvaluation(options: {
  evaluationId: string;
  repo: RepoConfig;
  config: RddExecutorConfig;
  onProgress?: RddProgress;
  spawnChild?: SpawnChild;
}): Promise<ResearchResult> {
  const { evaluationId, repo, config } = options;
  if (!config.enabled) return blocked('RDD_EXECUTION_DISABLED', 'Enable the local RDD executor only after reviewing its registry and dedicated worktree');
  if (!RUN_ID.test(evaluationId)) return blocked('RDD_EVALUATION_ID_INVALID', 'Use a locally registered evaluation ID');
  if (!repo.researchWorktreePath || !repo.researchBranch) return blocked('RDD_WORKTREE_NOT_CONFIGURED', 'Register a dedicated clean RDD worktree and fixed branch locally');
  if (!config.registryPath || !path.isAbsolute(config.registryPath) || !config.pythonExecutable || !path.isAbsolute(config.pythonExecutable)) {
    return blocked('RDD_LOCAL_EXECUTOR_CONFIG_MISSING', 'Configure the local RDD registry and MLX Python executable');
  }
  if (!Number.isInteger(config.timeoutMs) || config.timeoutMs < 1) return blocked('RDD_TIMEOUT_INVALID', 'Configure a positive local evaluation timeout');
  let expectedReports: string[] = [];
  try {
    const registry = JSON.parse(await readFile(config.registryPath, 'utf8')) as Record<string, unknown>;
    const registryRepo = typeof registry.repo_root === 'string' ? path.resolve(registry.repo_root) : '';
    const evaluations = registry.evaluations && typeof registry.evaluations === 'object' ? registry.evaluations as Record<string, unknown> : {};
    const artifactRoot = typeof registry.artifact_root === 'string' ? path.resolve(registry.artifact_root) : '';
    if (registry.schema !== 'adsagent.rdd-executor-registry.v1' || registryRepo !== path.resolve(repo.researchWorktreePath) || !artifactRoot || !Object.hasOwn(evaluations, evaluationId)) {
      return blocked('RDD_EVALUATION_REGISTRY_MISMATCH', 'The local registry must register this evaluation ID and point at the configured clean worktree');
    }
    expectedReports = ['parent.json', 'candidate.json'].map(name => path.join(artifactRoot, 'evaluations', evaluationId, name));
  } catch (error) {
    return blocked('RDD_LOCAL_REGISTRY_INVALID', `Read the local RDD registry and correct its schema or path: ${errorText(error)}`);
  }
  const spawnChild = options.spawnChild ?? (spawn as unknown as SpawnChild);
  const safeEnv: NodeJS.ProcessEnv = {
    PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR,
    VIRTUAL_ENV: process.env.VIRTUAL_ENV, PYTHONPATH: process.env.PYTHONPATH,
    HF_HOME: process.env.HF_HOME, HF_HUB_CACHE: process.env.HF_HUB_CACHE,
    TOKENIZERS_PARALLELISM: process.env.TOKENIZERS_PARALLELISM, PYTHONUNBUFFERED: '1',
  };
  let child: ChildProcess;
  try {
    child = spawnChild(config.pythonExecutable, ['-m', 'research.agentic_rl.rdd_evaluator', '--evaluation-id', evaluationId, '--registry', config.registryPath, '--execute'],
      { cwd: repo.researchWorktreePath, env: safeEnv, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (error) {
    return failed('RDD_EVALUATOR_SPAWN_FAILED', errorText(error));
  }
  let stdout = '';
  let stderr = '';
  const append = (prior: string, chunk: Buffer): string => (prior + chunk.toString('utf8')).slice(-OUTPUT_LIMIT);
  child.stdout?.on('data', (chunk: Buffer) => { stdout = append(stdout, chunk); void options.onProgress?.('RDD_EVALUATION_STDOUT'); });
  child.stderr?.on('data', (chunk: Buffer) => { stderr = append(stderr, chunk); void options.onProgress?.('RDD_EVALUATION_STDERR'); });
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true; child.kill('SIGTERM');
    setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); }, config.killGraceMs ?? 5_000).unref();
  }, config.timeoutMs);
  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve, reject) => {
    child.once('error', reject); child.once('close', (code, signal) => resolve({ code, signal }));
  }).catch(error => ({ code: -1, signal: null as NodeJS.Signals | null, error } as { code: number | null; signal: NodeJS.Signals | null; error?: unknown }));
  clearTimeout(timer);
  if (timedOut) return failed('RDD_EVALUATION_TIMEOUT', `Evaluation exceeded ${config.timeoutMs} ms; stdout_tail=${redact(stdout).slice(-1200)} stderr_tail=${redact(stderr).slice(-1200)}`);
  if ('error' in exit) return failed('RDD_EVALUATOR_CHILD_ERROR', errorText(exit.error));
  const payload = parseDispatchResult(stdout);
  if (!payload || payload.schema !== 'adsagent.rdd-evaluation-result.v1' || payload.evaluation_id !== evaluationId || payload.status !== 'COMPLETED' || exit.code !== 0) {
    return failed('RDD_EVALUATION_RESULT_INVALID', `Evaluation result did not pass schema/identity/status checks; exit=${exit.code}; stderr_tail=${redact(stderr).slice(-1200)}`);
  }
  const parentRate = payload.parent_valid_rate;
  const candidateRate = payload.candidate_valid_rate;
  const delta = payload.delta_valid_rate;
  const decision = payload.decision;
  if (![parentRate, candidateRate, delta].every(value => typeof value === 'number' && Number.isFinite(value)) ||
      !['DEV_GAIN_CANDIDATE', 'NO_GAIN', 'REGRESSION'].includes(String(decision)) || payload.champion_promoted !== false ||
      !/^[a-f0-9]{64}$/.test(String(payload.parent_report_sha256)) || !/^[a-f0-9]{64}$/.test(String(payload.candidate_report_sha256)) ||
      !Array.isArray(payload.reports) || payload.reports.length !== 2 || payload.reports.some(value => typeof value !== 'string') ||
      payload.reports.some((value, index) => path.resolve(String(value)) !== expectedReports[index])) {
    return failed('RDD_EVALUATION_EVIDENCE_INVALID', 'The paired report is missing comparable metrics, artifact hashes, or the no-promotion invariant');
  }
  return {
    status: 'DONE', goalAchieved: true,
    evidence: [{ kind: 'paired_development_evaluation', verified: true,
      summary: `Paired public-dev evaluation ${evaluationId}: parent=${parentRate}, candidate=${candidateRate}, delta=${delta}, decision=${decision}. This is development evidence only; Champion promotion remains false.`,
      artifactPaths: payload.reports as string[] }],
    nextAction: 'Use the paired failure/success traces to select the next RDD intervention; require fresh independent confirmation before any Champion consideration',
  };
}

function parseDispatchResult(stdout: string): Record<string, unknown> | undefined {
  for (const line of stdout.split(/\r?\n/).reverse()) {
    try { const parsed = JSON.parse(line) as unknown; if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>; }
    catch { /* runner logs are allowed; only a structured result line is authoritative */ }
  }
  return undefined;
}

function blocked(reason: string, nextAction: string): ResearchResult {
  return { status: 'BLOCKED', goalAchieved: false, evidence: [], blockingReason: reason, nextAction };
}
function failed(reason: string, detail: string): ResearchResult {
  return { status: 'FAILED', goalAchieved: false, evidence: [], blockingReason: `${reason}: ${redact(detail)}`, nextAction: 'Inspect the local executor diagnostics; do not auto-retry an uncertain training process' };
}
function errorText(error: unknown): string { return error instanceof Error ? error.message : String(error); }
function redact(value: string): string {
  return value.replace(/(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})/g, '[REDACTED_TOKEN]');
}
