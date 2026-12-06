import { applyResearchResult, createResearchState, prepareNext, startResearch } from '../src/research-engine.js';
import type { ResearchJob, ResearchResult } from '../src/types.js';

const job: ResearchJob = {
  id: 'ads-21-v0-sim',
  project: 'google-ads-strategy-agent-v1',
  goal: 'Determine whether the typed strategy review can produce auditable evidence.',
  hypothesis: 'A bounded review can produce one verified artifact per phase.',
  experimentType: 'CODE',
  expectedEvidence: ['phase artifact'],
  budget: { maxIterations: 4, maxRetries: 1, timeoutMs: 10_000 },
  artifactPaths: [],
  createdAt: new Date().toISOString(),
};

const results: ResearchResult[] = [
  result('DONE', false, 'experiment', 'EXPERIMENT'),
  result('DONE', false, 'evaluation', 'EVALUATION'),
  result('DONE', true, 'review'),
];
let state = createResearchState(job);
const trace = [state.status + ':' + state.job.experimentType];
for (const outcome of results) {
  state = startResearch(state);
  trace.push(state.status + ':' + state.job.experimentType);
  state = applyResearchResult(state, outcome);
  trace.push(state.status + ':' + state.job.experimentType);
  if (state.status !== 'NEXT') break;
  state = prepareNext(state);
  trace.push(state.status + ':' + state.job.experimentType);
}
console.log(JSON.stringify({ mode: 'SIMULATE', trace, final: state }, null, 2));

function result(status: ResearchResult['status'], goalAchieved: boolean, kind: string, nextExperimentType?: ResearchResult['nextExperimentType']): ResearchResult {
  return {
    status,
    goalAchieved,
    evidence: [{ kind, verified: true, summary: `verified ${kind} evidence`, artifactPaths: [`artifacts/${kind}.json`] }],
    nextGoal: goalAchieved ? undefined : 'Review the next typed phase evidence.',
    nextHypothesis: goalAchieved ? undefined : 'The next phase remains auditable.',
    nextExperimentType,
  };
}
