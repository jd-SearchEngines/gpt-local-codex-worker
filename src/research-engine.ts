import type { ResearchJob, ResearchResult, ResearchState } from './types.js';

export function createResearchState(job: ResearchJob, now = new Date().toISOString()): ResearchState {
  return {
    job,
    status: 'READY',
    attempt: 0,
    iteration: 1,
    failureStreak: 0,
    updatedAt: now,
    heartbeatAt: now,
    progressAt: now,
    artifactPaths: [],
  };
}

export function heartbeat(state: ResearchState, now = new Date().toISOString(), threadId?: string): ResearchState {
  return { ...state, threadId: threadId ?? state.threadId, heartbeatAt: now, progressAt: now, updatedAt: now };
}

export function startResearch(state: ResearchState, now = new Date().toISOString()): ResearchState {
  if (state.status !== 'READY') throw new Error(`INVALID_RESEARCH_TRANSITION: ${state.status} -> RUNNING`);
  return { ...heartbeat(state, now), status: 'RUNNING', attempt: state.attempt + 1, startedAt: state.startedAt ?? now };
}

export function applyResearchResult(state: ResearchState, result: ResearchResult, now = new Date().toISOString()): ResearchState {
  if (state.status !== 'RUNNING' && state.status !== 'VALIDATING') throw new Error(`INVALID_RESEARCH_RESULT_STATE: ${state.status}`);
  const validating = { ...heartbeat(state, now), status: 'VALIDATING' as const, result };
  if (result.status === 'BLOCKED') {
    return terminal(validating, 'BLOCKED', result.blockingReason ?? 'BLOCKED_WITHOUT_REASON', result.nextAction ?? 'Human review is required before continuing', now);
  }
  if (result.status === 'FAILED') {
    const failureStreak = state.failureStreak + 1;
    if (failureStreak <= state.job.budget.maxRetries) {
      return { ...validating, status: 'NEXT', failureStreak, nextAction: result.nextAction ?? 'Retry the same typed job after reviewing the failure', updatedAt: now };
    }
    return terminal({ ...validating, failureStreak }, 'FAILED', 'RETRY_LIMIT_EXCEEDED', result.nextAction ?? `Stop and review the failed evidence: ${result.blockingReason ?? 'unknown failure'}`, now);
  }
  if (!verifiedEvidence(result)) {
    return terminal(validating, 'FAILED', 'UNKNOWN_RESULT_OR_UNVERIFIED_EVIDENCE', 'Review the structured result; text PASS is not accepted', now);
  }
  if (result.goalAchieved) {
    return { ...validating, status: 'DONE', failureStreak: 0, artifactPaths: uniquePaths(result), updatedAt: now };
  }
  if (state.iteration >= state.job.budget.maxIterations) {
    return terminal({ ...validating, artifactPaths: uniquePaths(result) }, 'BLOCKED', 'BUDGET_EXHAUSTED', 'Increase the local research budget manually or stop the study', now);
  }
  if (!result.nextGoal || !result.nextHypothesis) {
    return terminal({ ...validating, artifactPaths: uniquePaths(result) }, 'BLOCKED', 'NEXT_CANDIDATE_MISSING', 'Provide a typed next_goal and next_hypothesis after reviewing the evidence', now);
  }
  const nextJob: ResearchJob = {
    ...state.job,
    id: `${state.job.id}.r${state.iteration + 1}`,
    parent: state.job.id,
    goal: result.nextGoal,
    hypothesis: result.nextHypothesis,
    experimentType: result.nextExperimentType ?? state.job.experimentType,
    artifactPaths: uniquePaths(result),
    createdAt: now,
  };
  return {
    ...validating,
    status: 'NEXT',
    failureStreak: 0,
    artifactPaths: uniquePaths(result),
    nextJob,
    nextAction: 'Review and locally authorize the typed next candidate before execution',
    updatedAt: now,
  };
}

export function prepareNext(state: ResearchState, now = new Date().toISOString()): ResearchState {
  if (state.status !== 'NEXT') throw new Error(`INVALID_NEXT_STATE: ${state.status}`);
  const job = state.nextJob ?? { ...state.job, artifactPaths: state.artifactPaths };
  return {
    job,
    status: 'READY',
    attempt: state.nextJob ? 0 : state.attempt,
    iteration: state.nextJob ? state.iteration + 1 : state.iteration,
    failureStreak: state.nextJob ? 0 : state.failureStreak,
    updatedAt: now,
    heartbeatAt: now,
    progressAt: now,
    artifactPaths: job.artifactPaths,
  };
}

export function timeoutResult(timeoutMs: number): ResearchResult {
  return {
    status: 'FAILED',
    goalAchieved: false,
    evidence: [],
    blockingReason: `TIMEOUT_EXCEEDED_${timeoutMs}MS`,
    nextAction: 'Inspect the heartbeat and resume only after confirming the local worker is safe',
  };
}

function verifiedEvidence(result: ResearchResult): boolean {
  return result.evidence.length > 0 && result.evidence.every((item) => item.verified && item.summary.trim() !== '');
}

function uniquePaths(result: ResearchResult): string[] {
  return [...new Set(result.evidence.flatMap((item) => item.artifactPaths))];
}

function terminal(state: ResearchState, status: 'FAILED' | 'BLOCKED', reason: string, nextAction: string, now: string): ResearchState {
  return { ...state, status, blockingReason: reason, nextAction, updatedAt: now };
}
