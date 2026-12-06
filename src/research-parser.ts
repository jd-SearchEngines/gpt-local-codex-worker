import { parse } from 'yaml';
import { RESEARCH_EXPERIMENT_TYPES, type ResearchBudget, type ResearchExperimentType, type ResearchJob } from './types.js';

const FORBIDDEN_KEYS = new Set(['command', 'commands', 'shell', 'script', 'exec', 'executable', 'permissions', 'permission', 'credential', 'credentials', 'token', 'api_key', 'apikey', 'secret']);

function text(value: unknown, name: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${name} must be a non-empty string`);
  return value.trim();
}

function list(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length === 0) throw new Error(`${name} must be a non-empty list`);
  return value.map((item) => text(item, name));
}

function positiveInt(value: unknown, name: string, fallback: number): number {
  if (value === undefined) return fallback;
  if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`${name} must be a positive integer`);
  return value as number;
}

function source(body: string): Record<string, unknown> | undefined {
  const fenced = body.match(/```(?:yaml|yml)?\s*\n([\s\S]*?)\n```/i);
  const raw = parse(fenced?.[1] ?? body) as Record<string, unknown> | null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('Issue body must contain a YAML mapping');
  if (raw.research_job === undefined) return undefined;
  if (!raw.research_job || typeof raw.research_job !== 'object' || Array.isArray(raw.research_job)) throw new Error('research_job must be a YAML mapping');
  return raw.research_job as Record<string, unknown>;
}

function rejectUnsafeKeys(value: unknown, path = 'research_job'): void {
  if (!value || typeof value !== 'object') return;
  if (Array.isArray(value)) {
    for (const item of value) rejectUnsafeKeys(item, path);
    return;
  }
  for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_KEYS.has(key.toLowerCase())) throw new Error(`UNTRUSTED_FIELD: ${path}.${key} is not accepted`);
    rejectUnsafeKeys(child, `${path}.${key}`);
  }
}

export function parseResearchJobBody(body: string, defaults: { timeoutMs: number; maxIterations: number; maxRetries: number }): Omit<ResearchJob, 'createdAt'> | undefined {
  const raw = source(body);
  if (!raw) return undefined;
  rejectUnsafeKeys(raw);
  const id = text(raw.id, 'research_job.id');
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(id)) throw new Error('research_job.id contains unsupported characters');
  const experimentType = text(raw.experiment_type, 'research_job.experiment_type').toUpperCase() as ResearchExperimentType;
  if (!RESEARCH_EXPERIMENT_TYPES.includes(experimentType)) throw new Error(`UNSUPPORTED_EXPERIMENT_TYPE: ${experimentType}`);
  const budgetRaw = raw.budget;
  if (budgetRaw !== undefined && (!budgetRaw || typeof budgetRaw !== 'object' || Array.isArray(budgetRaw))) throw new Error('research_job.budget must be a YAML mapping');
  const budget = (budgetRaw ?? {}) as Record<string, unknown>;
  const result: Omit<ResearchJob, 'createdAt'> = {
    id,
    parent: raw.parent === undefined ? undefined : text(raw.parent, 'research_job.parent'),
    project: text(raw.project, 'research_job.project'),
    goal: text(raw.goal, 'research_job.goal'),
    hypothesis: text(raw.hypothesis, 'research_job.hypothesis'),
    experimentType,
    expectedEvidence: list(raw.expected_evidence, 'research_job.expected_evidence'),
    budget: {
      timeoutMs: positiveInt(budget.timeout_ms, 'research_job.budget.timeout_ms', defaults.timeoutMs),
      maxIterations: positiveInt(budget.max_iterations, 'research_job.budget.max_iterations', defaults.maxIterations),
      maxRetries: positiveInt(budget.max_retries, 'research_job.budget.max_retries', defaults.maxRetries),
    } satisfies ResearchBudget,
    // Paths are generated locally from the job id; the issue cannot select a path.
    artifactPaths: [],
  };
  return result;
}
