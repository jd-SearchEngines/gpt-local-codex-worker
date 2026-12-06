import { RESEARCH_EXPERIMENT_TYPES, type ResearchEvidence, type ResearchResult, type ResearchExperimentType } from './types.js';

export function parseResearchResultText(response: string): ResearchResult {
  const jsonText = response.match(/\x60\x60\x60json\s*\n([\s\S]*?)\n\x60\x60\x60/i)?.[1] ?? extractObject(response);
  if (!jsonText) throw new Error('UNKNOWN_RESULT: no structured JSON result was returned');
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    throw new Error('UNKNOWN_RESULT: structured result is not valid JSON');
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('UNKNOWN_RESULT: result must be a JSON object');
  const value = raw as Record<string, unknown>;
  const status = value.status;
  if (status !== 'DONE' && status !== 'FAILED' && status !== 'BLOCKED') throw new Error('UNKNOWN_RESULT: status is not an allowed result status');
  if (typeof value.goal_achieved !== 'boolean') throw new Error('UNKNOWN_RESULT: goal_achieved must be boolean');
  if (!Array.isArray(value.evidence)) throw new Error('UNKNOWN_RESULT: evidence must be a list');
  const evidence: ResearchEvidence[] = value.evidence.map((item, index) => parseEvidence(item, index));
  return {
    status,
    goalAchieved: value.goal_achieved,
    evidence,
    nextGoal: optionalText(value.next_goal, 'next_goal'),
    nextHypothesis: optionalText(value.next_hypothesis, 'next_hypothesis'),
    nextExperimentType: optionalType(value.next_experiment_type),
    blockingReason: optionalText(value.blocking_reason, 'blocking_reason'),
    nextAction: optionalText(value.next_action, 'next_action'),
  };
}

function optionalType(value: unknown): ResearchExperimentType | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || !RESEARCH_EXPERIMENT_TYPES.includes(value.toUpperCase() as ResearchExperimentType)) throw new Error('UNKNOWN_RESULT: next_experiment_type is not allowed');
  return value.toUpperCase() as ResearchExperimentType;
}

function parseEvidence(value: unknown, index: number): ResearchEvidence {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('UNKNOWN_RESULT: evidence[' + index + '] must be an object');
  const item = value as Record<string, unknown>;
  if (typeof item.kind !== 'string' || item.kind.trim() === '') throw new Error('UNKNOWN_RESULT: evidence[' + index + '].kind is required');
  if (typeof item.verified !== 'boolean') throw new Error('UNKNOWN_RESULT: evidence[' + index + '].verified must be boolean');
  if (typeof item.summary !== 'string' || item.summary.trim() === '') throw new Error('UNKNOWN_RESULT: evidence[' + index + '].summary is required');
  if (!Array.isArray(item.artifact_paths) || !item.artifact_paths.every((path) => typeof path === 'string' && safeRelativePath(path))) throw new Error('UNKNOWN_RESULT: evidence[' + index + '].artifact_paths must contain safe relative paths');
  return { kind: item.kind.trim(), verified: item.verified, summary: item.summary.trim(), artifactPaths: item.artifact_paths as string[] };
}

function optionalText(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.trim() === '') throw new Error('UNKNOWN_RESULT: ' + name + ' must be a non-empty string when present');
  return value.trim();
}

function extractObject(value: string): string | undefined {
  const start = value.indexOf('{');
  const end = value.lastIndexOf('}');
  return start >= 0 && end > start ? value.slice(start, end + 1) : undefined;
}

function safeRelativePath(value: string): boolean {
  return value.length > 0 && !value.startsWith('/') && !value.includes('..') && !/[\u0000\n\r]/.test(value);
}
