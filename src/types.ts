export type TaskStatus = 'RUNNING' | 'DONE' | 'BLOCKED' | 'FAILED';

export type TaskSpec = {
  taskId: string;
  targetRepo: string;
  baseBranch: string;
  goal: string;
  acceptance: string[];
  constraints: string[];
  decisionRequired: string[];
};

export type RepoConfig = {
  path: string;
  remote: string;
  networkAccess?: boolean;
  /** Dedicated clean checkout for locally registered RDD jobs. */
  researchWorktreePath?: string;
  researchBranch?: string;
};

export type RunState = {
  currentTask: string;
  issueNumber: number;
  repo: string;
  task: TaskSpec;
  threadId?: string;
  status: TaskStatus;
  startedAt: string;
  updatedAt: string;
};

export type RunResult = {
  status: 'DONE' | 'BLOCKED' | 'FAILED';
  threadId: string;
  finalResponse: string;
};

export const RESEARCH_EXPERIMENT_TYPES = ['CODE', 'EXPERIMENT', 'EVALUATION', 'REVIEW'] as const;
export type ResearchExperimentType = typeof RESEARCH_EXPERIMENT_TYPES[number];
export type ResearchStatus = 'READY' | 'RUNNING' | 'VALIDATING' | 'DONE' | 'FAILED' | 'BLOCKED' | 'NEXT';

export type ResearchBudget = {
  maxIterations: number;
  maxRetries: number;
  timeoutMs: number;
};

/** Normalized input from a trusted, typed task source. It never contains a shell command or permission request. */
export type ResearchJob = {
  id: string;
  parent?: string;
  project: string;
  goal: string;
  hypothesis: string;
  experimentType: ResearchExperimentType;
  expectedEvidence: string[];
  budget: ResearchBudget;
  artifactPaths: string[];
  issueNumber?: number;
  author?: string;
  createdAt: string;
};

export type ResearchEvidence = {
  kind: string;
  verified: boolean;
  summary: string;
  artifactPaths: string[];
};

export type ResearchResult = {
  status: 'DONE' | 'FAILED' | 'BLOCKED';
  goalAchieved: boolean;
  evidence: ResearchEvidence[];
  nextGoal?: string;
  nextHypothesis?: string;
  nextExperimentType?: ResearchExperimentType;
  blockingReason?: string;
  nextAction?: string;
};

export type RddCycleSource = {
  id: string;
  sha256?: string;
  status: 'READ' | 'MISSING' | 'ERROR';
  excerpt?: string;
};

export type RddCycleSnapshot = {
  protocol: 'adaptive-rdd-v1';
  trigger: 'START' | 'RESUME' | 'NEXT';
  status: 'READY' | 'PARTIAL' | 'UNAVAILABLE';
  capturedAt: string;
  snapshotId: string;
  previousSnapshotId?: string;
  changedSourceIds: string[];
  sources: RddCycleSource[];
};

export type ResearchState = {
  job: ResearchJob;
  status: ResearchStatus;
  attempt: number;
  iteration: number;
  failureStreak: number;
  threadId?: string;
  startedAt?: string;
  updatedAt: string;
  heartbeatAt: string;
  progressAt: string;
  result?: ResearchResult;
  artifactPaths: string[];
  blockingReason?: string;
  nextAction?: string;
  nextJob?: ResearchJob;
  rddCycle?: RddCycleSnapshot;
};
