import type { ResearchJob } from './types.js';

export type ResearchPolicy = {
  allowedAuthors: Set<string>;
  project: string;
};

export function authorizeResearchJob(job: ResearchJob, policy: ResearchPolicy, author: string | undefined): void {
  if (!author || !policy.allowedAuthors.has(author)) throw new Error('AUTHOR_NOT_ALLOWED: research author is not locally authorized');
  if (job.project !== policy.project) throw new Error(`PROJECT_FILTERED: expected ${policy.project}, found ${job.project}`);
  if (job.experimentType === 'EXPERIMENT' || job.experimentType === 'EVALUATION') {
    // These types are request records in V0. A separate, user-controlled executor is required.
    return;
  }
}

export function validateRecovery(state: { job: ResearchJob }, policy: ResearchPolicy): void {
  if (state.job.project !== policy.project) throw new Error(`RECOVERY_PROJECT_FILTERED: ${state.job.project}`);
  if (!state.job.author || !policy.allowedAuthors.has(state.job.author)) throw new Error('RECOVERY_AUTHOR_NOT_ALLOWED: saved job author is not locally authorized');
}
