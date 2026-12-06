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
  await store.writeState({ ...state, threadId: 'thread-1' });
  assert.equal((await store.readState())?.threadId, 'thread-1');
  assert.equal(await store.hasJob(state.job.id), true);
  const release = await store.acquireLock();
  await assert.rejects(() => store.acquireLock(), /RESEARCH_WORKER_LOCKED/);
  await release();
  const reloaded = new ResearchStore(home);
  assert.equal((await reloaded.readState())?.heartbeatAt, '2026-12-06T00:00:00.000Z');
  assert.match(await readFile(path.join(home, 'state.json'), 'utf8'), /thread-1/);
});
