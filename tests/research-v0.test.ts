import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyResearchResult, createResearchState, prepareNext, startResearch, timeoutResult } from '../src/research-engine.js';
import { parseResearchJobBody } from '../src/research-parser.js';
import { parseResearchResultText } from '../src/research-result.js';
import { authorizeResearchJob, validateRecovery } from '../src/research-policy.js';
import { ResearchStore } from '../src/research-store.js';
import type { ResearchJob, ResearchResult } from '../src/types.js';
import { captureRddCycle } from '../src/rdd-cycle.js';
import { buildResearchPrompt } from '../src/research-prompt.js';

function job(overrides: Partial<ResearchJob> = {}): ResearchJob {
  return {
    id: 'ads-21-r1',
    project: 'google-ads-strategy-agent-v1',
    goal: 'test a bounded hypothesis',
    hypothesis: 'typed evidence is reviewable',
    experimentType: 'CODE',
    expectedEvidence: ['test artifact'],
    budget: { maxIterations: 3, maxRetries: 1, timeoutMs: 1000 },
    artifactPaths: [],
    createdAt: '2026-12-06T00:00:00.000Z',
    ...overrides,
  };
}

function done(goalAchieved: boolean, nextExperimentType?: ResearchResult['nextExperimentType']): ResearchResult {
  return {
    status: 'DONE',
    goalAchieved,
    evidence: [{ kind: 'test', verified: true, summary: 'verified test evidence', artifactPaths: ['artifacts/test.json'] }],
    nextGoal: goalAchieved ? undefined : 'next typed goal',
    nextHypothesis: goalAchieved ? undefined : 'next typed hypothesis',
    nextExperimentType,
  };
}

test('simulates code -> experiment -> evaluation -> next and goal completion', () => {
  let state = startResearch(createResearchState(job()));
  state = applyResearchResult(state, done(false, 'EXPERIMENT'));
  assert.equal(state.status, 'NEXT');
  state = prepareNext(state);
  assert.equal(state.job.experimentType, 'EXPERIMENT');
  state = startResearch(state);
  state = applyResearchResult(state, done(false, 'EVALUATION'));
  state = prepareNext(state);
  assert.equal(state.job.experimentType, 'EVALUATION');
  state = startResearch(state);
  state = applyResearchResult(state, done(true));
  assert.equal(state.status, 'DONE');
});

test('retries one failure, then stops at the retry limit', () => {
  let state = startResearch(createResearchState(job()));
  const failed: ResearchResult = { status: 'FAILED', goalAchieved: false, evidence: [], blockingReason: 'TEST_FAILURE' };
  state = applyResearchResult(state, failed);
  assert.equal(state.status, 'NEXT');
  state = startResearch(prepareNext(state));
  state = applyResearchResult(state, failed);
  assert.equal(state.status, 'FAILED');
  assert.equal(state.blockingReason, 'RETRY_LIMIT_EXCEEDED');
});

test('fails closed for unknown result and unverified evidence', () => {
  assert.throws(() => parseResearchResultText('PASS'), /UNKNOWN_RESULT/);
  let state = startResearch(createResearchState(job()));
  state = applyResearchResult(state, { status: 'DONE', goalAchieved: true, evidence: [{ kind: 'test', verified: false, summary: 'not verified', artifactPaths: [] }] });
  assert.equal(state.status, 'FAILED');
  assert.equal(state.blockingReason, 'UNKNOWN_RESULT_OR_UNVERIFIED_EVIDENCE');
});

test('handles timeout, explicit block, budget exhaustion, and duplicate-safe typed parsing', () => {
  let state = startResearch(createResearchState(job({ budget: { maxIterations: 1, maxRetries: 1, timeoutMs: 7 } })));
  state = applyResearchResult(state, timeoutResult(7));
  assert.equal(state.status, 'NEXT');
  state = startResearch(prepareNext(state));
  state = applyResearchResult(state, { status: 'BLOCKED', goalAchieved: false, evidence: [], blockingReason: 'HUMAN_AUTH_REQUIRED', nextAction: 'review' });
  assert.equal(state.status, 'BLOCKED');
  let budget = startResearch(createResearchState(job({ budget: { maxIterations: 1, maxRetries: 1, timeoutMs: 7 } })));
  budget = applyResearchResult(budget, done(false));
  assert.equal(budget.blockingReason, 'BUDGET_EXHAUSTED');
  const parsed = parseResearchJobBody(`research_job:
  id: ads-21-r1
  project: google-ads-strategy-agent-v1
  experiment_type: CODE
  goal: typed goal
  hypothesis: typed hypothesis
  expected_evidence: [test artifact]
  budget: { max_iterations: 2 }
`, { timeoutMs: 10, maxIterations: 2, maxRetries: 1 });
  assert.equal(parsed?.id, 'ads-21-r1');
  assert.equal(parseResearchJobBody('```yaml\n' + `research_job:
  id: fenced
  project: google-ads-strategy-agent-v1
  experiment_type: REVIEW
  goal: typed goal
  hypothesis: typed hypothesis
  expected_evidence: [review artifact]
` + '\n```', { timeoutMs: 10, maxIterations: 2, maxRetries: 1 })?.id, 'fenced');
  assert.throws(() => parseResearchJobBody(`research_job:
  id: unsafe
  project: google-ads-strategy-agent-v1
  experiment_type: CODE
  goal: typed goal
  hypothesis: typed hypothesis
  expected_evidence: [test artifact]
  shell: rm -rf /
`, { timeoutMs: 10, maxIterations: 2, maxRetries: 1 }), /UNTRUSTED_FIELD/);
});

test('filters other projects and persists restart state, heartbeat, and lock', async () => {
  assert.throws(() => authorizeResearchJob(job({ project: 'other-project' }), { allowedAuthors: new Set(['alice']), project: 'google-ads-strategy-agent-v1' }, 'alice'), /PROJECT_FILTERED/);
  assert.throws(() => authorizeResearchJob(job(), { allowedAuthors: new Set(['alice']), project: 'google-ads-strategy-agent-v1' }, 'bob'), /AUTHOR_NOT_ALLOWED/);
  assert.throws(() => validateRecovery({ job: job({ author: 'bob' }) }, { allowedAuthors: new Set(['alice']), project: 'google-ads-strategy-agent-v1' }), /RECOVERY_AUTHOR_NOT_ALLOWED/);
  const home = await mkdtemp(path.join(os.tmpdir(), 'research-v0-'));
  const store = new ResearchStore(home);
  await store.initialize();
  const state = startResearch(createResearchState(job()), '2026-12-06T00:00:00.000Z');
  await store.jobRecord(state.job.id, state.job);
  const rddCycle = await captureRddCycle(undefined, undefined, 'START', '2026-12-06T00:00:00.000Z');
  await store.writeState({ ...state, threadId: 'thread-1', rddCycle });
  assert.equal((await store.readState())?.threadId, 'thread-1');
  assert.equal(await store.hasJob(state.job.id), true);
  const release = await store.acquireLock();
  await assert.rejects(() => store.acquireLock(), /RESEARCH_WORKER_LOCKED/);
  await release();
  const reloaded = new ResearchStore(home);
  assert.equal((await reloaded.readState())?.heartbeatAt, '2026-12-06T00:00:00.000Z');
  assert.equal((await reloaded.readState())?.rddCycle?.snapshotId, rddCycle.snapshotId);
  assert.match(await readFile(path.join(home, 'state.json'), 'utf8'), /thread-1/);
});

test('RDD cycle snapshot hashes policy sources, detects changes, and fails honestly when absent', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rdd-policy-'));
  const policy = path.join(root, 'research/agentic_rl/RDD_ENFORCEMENT.md');
  await (await import('node:fs/promises')).mkdir(path.dirname(policy), { recursive: true });
  await (await import('node:fs/promises')).writeFile(policy, '# RDD policy v1\nUse matched evaluation.');
  const first = await captureRddCycle(root, undefined, 'START', '2026-12-12T00:00:00.000Z');
  assert.equal(first.status, 'PARTIAL');
  assert.equal(first.sources.find((source) => source.id === 'policy')?.status, 'READ');
  assert.match(first.sources.find((source) => source.id === 'policy')?.sha256 ?? '', /^[a-f0-9]{64}$/);
  const promptContext = (await import('../src/rdd-cycle.js')).formatRddCycleContext(first);
  assert.match(promptContext, /Use matched evaluation/);
  await (await import('node:fs/promises')).writeFile(policy, '# RDD policy v2\nPreserve failures.');
  const resumed = await captureRddCycle(root, first, 'RESUME', '2026-12-12T00:01:00.000Z');
  assert.equal(resumed.previousSnapshotId, first.snapshotId);
  assert.deepEqual(resumed.changedSourceIds, ['policy']);
  assert.match((await import('../src/rdd-cycle.js')).formatRddCycleContext(resumed), /Changed since prior checkpoint: policy/);
  const unavailable = await captureRddCycle(undefined);
  assert.equal(unavailable.status, 'UNAVAILABLE');
  assert.match((await import('../src/rdd-cycle.js')).formatRddCycleContext(unavailable), /Source snapshot: NOT_CAPTURED|RDD snapshot: UNAVAILABLE/);
  const prompt = buildResearchPrompt(job(), 'google-ads-strategy-agent-v1', promptContext);
  assert.match(prompt, /Research-driven development context/);
  assert.match(prompt, /Use matched evaluation/);
  const experimentPrompt = buildResearchPrompt(job({ experimentType: 'EXPERIMENT' }), 'google-ads-strategy-agent-v1', promptContext);
  assert.match(experimentPrompt, /fixed local RDD dispatcher/);
  assert.match(experimentPrompt, /registered ID/);
  assert.match(experimentPrompt, /return BLOCKED rather than simulating execution/);
});

test('RDD cycle reads the complete standing-goal source set from the configured root', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'rdd-full-policy-'));
  const base = path.join(root, 'research/agentic_rl');
  const paths = [
    'GOAL.md', 'RESEARCH_DRIVEN_DEVELOPMENT.md', 'RDD_ENFORCEMENT.md', 'RESEARCH_RADAR.md',
    'TECH_ADOPTION.md', 'REJECTED_METHODS.md', 'STATUS.md', 'EXPERIMENTS.md',
  ];
  await (await import('node:fs/promises')).mkdir(base, { recursive: true });
  for (const file of paths) await (await import('node:fs/promises')).writeFile(path.join(base, file), `# ${file}\nKeep evidence.`);
  const snapshot = await captureRddCycle(root, undefined, 'START', '2026-12-12T00:02:00.000Z');
  assert.equal(snapshot.status, 'READY');
  assert.equal(snapshot.sources.length, paths.length);
  assert.equal(snapshot.sources.every((source) => source.status === 'READ' && /^[a-f0-9]{64}$/.test(source.sha256 ?? '')), true);
  const context = (await import('../src/rdd-cycle.js')).formatRddCycleContext(snapshot);
  assert.match(context, /Source rdd_protocol: READ/);
  assert.match(context, /Source goal: READ/);
  assert.match(context, /Source radar: READ/);
  assert.match(context, /Source rejected: READ/);
  assert.match(context, /Independent cross-review triggers/);
  assert.match(context, /sanitized commit-bound challenger review/);
});
