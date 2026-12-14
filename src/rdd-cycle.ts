import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RddCycleSnapshot, RddCycleSource } from './types.js';

const DOCUMENTS = [
  ['goal', 'research/agentic_rl/GOAL.md'],
  ['rdd_protocol', 'research/agentic_rl/RESEARCH_DRIVEN_DEVELOPMENT.md'],
  ['policy', 'research/agentic_rl/RDD_ENFORCEMENT.md'],
  ['radar', 'research/agentic_rl/RESEARCH_RADAR.md'],
  ['adoption', 'research/agentic_rl/TECH_ADOPTION.md'],
  ['rejected', 'research/agentic_rl/REJECTED_METHODS.md'],
  ['status', 'research/agentic_rl/STATUS.md'],
  ['experiments', 'research/agentic_rl/EXPERIMENTS.md'],
] as const;
const EXCERPT_LIMIT = 1100;

export async function captureRddCycle(root: string | undefined, previous?: RddCycleSnapshot,
  trigger: RddCycleSnapshot['trigger'] = 'START', now = new Date().toISOString()): Promise<RddCycleSnapshot> {
  const sources: RddCycleSource[] = [];
  if (root && path.isAbsolute(root)) {
    for (const [id, relative] of DOCUMENTS) {
      try {
        const content = await readFile(path.join(root, relative), 'utf8');
        sources.push({ id, sha256: sha256(content), status: 'READ', excerpt: safeExcerpt(content) });
      } catch (error) {
        sources.push({ id, status: (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'MISSING' : 'ERROR' });
      }
    }
  } else {
    for (const [id] of DOCUMENTS) sources.push({ id, status: 'MISSING' });
  }
  const readCount = sources.filter((source) => source.status === 'READ').length;
  const snapshotId = sha256(JSON.stringify(sources.map(({ id, sha256: hash, status }) => ({ id, hash, status }))));
  const previousHashes = new Map(previous?.sources.map((source) => [source.id, `${source.status}:${source.sha256 ?? ''}`]));
  const changedSourceIds = previous
    ? sources.filter((source) => previousHashes.get(source.id) !== `${source.status}:${source.sha256 ?? ''}`).map((source) => source.id)
    : [];
  return {
    protocol: 'adaptive-rdd-v1', trigger, status: readCount === 0 ? 'UNAVAILABLE' : readCount === DOCUMENTS.length ? 'READY' : 'PARTIAL',
    capturedAt: now, snapshotId, previousSnapshotId: previous?.snapshotId, changedSourceIds, sources,
  };
}

export function formatRddCycleContext(snapshot?: RddCycleSnapshot): string {
  const fixedProtocol = [
    'Adaptive RDD protocol (built-in): inspect the latest genuine metrics/traces; select the highest-value next action; make a bounded change; evaluate against a comparable baseline; keep, reject, or revise based on artifacts; continue from the result.',
    'Hard boundaries: no real advertising writes, private/locked Gold leakage, unsafe promotion, or unverified capability claims. Tests and commits prove engineering behavior, not model capability. Reuse existing runner/state and avoid duplicate workers.',
    'Independent cross-review triggers: before admitting a new task family/Gold, high-impact verifier/reward/RL changes, split/evaluation changes, or candidate promotion, require a sanitized commit-bound challenger review and deterministic counterexample/retest. Prefer verified DSH + DeepSeek Pro for high-risk review; expose no credentials/private Gold. If reviewer safety or availability is unverified, record BLOCKED/NOT_RUN and keep only the affected admission/promotion gated while continuing unrelated safe work.',
    'Search external research only when a material evidence gap or new failure warrants it. No mandatory browsing or fixed phase checklist. Preserve failures and historical reports.',
  ];
  if (!snapshot) return [...fixedProtocol, 'Current RDD source snapshot: NOT_CAPTURED. Do not claim external RDD documents were read.'].join('\n');
  const lines = [...fixedProtocol, `RDD snapshot: ${snapshot.status}; trigger=${snapshot.trigger}; id=${snapshot.snapshotId}`];
  for (const source of snapshot.sources) {
    lines.push(`Source ${source.id}: ${source.status}${source.sha256 ? ` sha256=${source.sha256}` : ''}`);
    if (source.excerpt) lines.push(`Context: ${source.excerpt}`);
  }
  if (snapshot.changedSourceIds.length) lines.push(`Changed since prior checkpoint: ${snapshot.changedSourceIds.join(', ')}`);
  return lines.join('\n');
}

function safeExcerpt(content: string): string {
  return content.slice(0, EXCERPT_LIMIT)
    .replace(/(sk-[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9_]{12,}|github_pat_[A-Za-z0-9_]{12,})/g, '[REDACTED]')
    .replace(/\/(?:Users|private\/var|tmp)\/[^\s)\x60]+/g, '[LOCAL_PATH]')
    .replace(/\s+/g, ' ').trim();
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
