import os from 'node:os';
import path from 'node:path';

export type WorkerConfig = {
  githubToken: string;
  taskBusOwner: string;
  taskBusRepo: string;
  allowedAuthors: Set<string>;
  reposFile: string;
  workerHome: string;
  pollIntervalMs: number;
  model?: string;
  researchHome: string;
  researchProject: string;
  researchDryRun: boolean;
  researchTimeoutMs: number;
  researchMaxIterations: number;
  researchMaxRetries: number;
  rddExecutionEnabled: boolean;
  rddRegistryPath?: string;
  rddPythonExecutable?: string;
  /** Optional local read-only root for RDD policy and current research context. */
  rddPolicyRoot?: string;
};

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function splitRepo(value: string): { owner: string; repo: string } {
  const match = /^([^/]+)\/([^/]+)$/.exec(value.trim());
  if (!match) throw new Error(`Invalid CODEX_TASK_BUS_REPO: ${value}`);
  return { owner: match[1]!, repo: match[2]! };
}

export function loadConfig(): WorkerConfig {
  const taskBus = splitRepo(required('CODEX_TASK_BUS_REPO'));
  const workerHome = process.env.WORKER_HOME ?? path.join(os.homedir(), '.gpt-local-codex-worker');
  const authors = (process.env.ALLOWED_TASK_AUTHORS ?? '').split(',').map((value) => value.trim()).filter(Boolean);
  if (authors.length === 0) throw new Error('ALLOWED_TASK_AUTHORS must contain at least one GitHub login');
  return {
    githubToken: process.env.GITHUB_TOKEN ?? process.env.GH_TOKEN ?? required('GITHUB_TOKEN'),
    taskBusOwner: taskBus.owner,
    taskBusRepo: taskBus.repo,
    allowedAuthors: new Set(authors),
    reposFile: process.env.REPOS_FILE ?? path.join(workerHome, 'repos.json'),
    workerHome,
    pollIntervalMs: Number(process.env.POLL_INTERVAL_MS ?? 10_000),
    model: process.env.CODEX_MODEL || undefined,
    researchHome: process.env.RESEARCH_HOME ?? path.join(workerHome, 'research-v0'),
    researchProject: process.env.RESEARCH_PROJECT ?? 'google-ads-strategy-agent-v1',
    // Research is deliberately read-only until the user explicitly opts in.
    researchDryRun: process.env.RESEARCH_DRY_RUN !== 'false',
    researchTimeoutMs: boundedNumber(process.env.RESEARCH_TIMEOUT_MS, 30 * 60_000),
    researchMaxIterations: boundedNumber(process.env.RESEARCH_MAX_ITERATIONS, 2),
    researchMaxRetries: boundedNumber(process.env.RESEARCH_MAX_RETRIES, 1),
    // RDD dispatch remains opt-in and requires a local registry + interpreter.
    rddExecutionEnabled: process.env.RDD_EXECUTION_ENABLED === 'true',
    rddRegistryPath: process.env.RDD_EXECUTOR_REGISTRY || undefined,
    rddPythonExecutable: process.env.RDD_PYTHON_EXECUTABLE || undefined,
    rddPolicyRoot: process.env.RDD_POLICY_ROOT || undefined,
  };
}

function boundedNumber(value: string | undefined, fallback: number): number {
  const parsed = value === undefined ? fallback : Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) throw new Error(`Expected a positive integer, got: ${value ?? fallback}`);
  return parsed;
}
