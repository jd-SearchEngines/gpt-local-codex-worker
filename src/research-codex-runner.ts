import { Codex, type ThreadEvent } from '@openai/codex-sdk';
import type { RepoConfig, ResearchJob, ResearchResult } from './types.js';
import { parseResearchResultText } from './research-result.js';
import { buildResearchPrompt } from './research-prompt.js';
import { ResearchStore } from './research-store.js';
import { formatRddCycleContext } from './rdd-cycle.js';
import type { RddCycleSnapshot } from './types.js';

export type ResearchExecution = {
  threadId: string;
  finalResponse: string;
  result: ResearchResult;
};

export async function runResearchCodexJob(options: {
  job: ResearchJob;
  repoAlias: string;
  repo: RepoConfig;
  store: ResearchStore;
  resumeThreadId?: string;
  model?: string;
  timeoutMs: number;
  rddCycle?: RddCycleSnapshot;
  onProgress?: (progress: { threadId?: string; eventType: string }) => Promise<void>;
}): Promise<ResearchExecution> {
  const codex = new Codex();
  const threadOptions = {
    model: options.model,
    threadSource: 'gpt-local-codex-worker-research-v0',
    sandboxMode: 'workspace-write' as const,
    workingDirectory: options.repo.path,
    networkAccessEnabled: false,
    approvalPolicy: 'never' as const,
    webSearchMode: 'disabled' as const,
  };
  const thread = options.resumeThreadId ? codex.resumeThread(options.resumeThreadId, threadOptions) : codex.startThread(threadOptions);
  const run = collect(thread.runStreamed(buildResearchPrompt(options.job, options.repoAlias, formatRddCycleContext(options.rddCycle))), options);
  const collected = await withTimeout(run, options.timeoutMs);
  if (collected.timedOut) {
    return { threadId: collected.threadId || options.resumeThreadId || '', finalResponse: 'Research Codex execution timed out', result: { status: 'FAILED', goalAchieved: false, evidence: [], blockingReason: 'TIMEOUT_EXCEEDED', nextAction: 'Review the local worker before resuming' } };
  }
  const threadId = collected.threadId || thread.id || options.resumeThreadId || '';
  if (!threadId) throw new Error('Codex did not return a research thread id');
  if (collected.failed) return { threadId, finalResponse: collected.finalResponse, result: { status: 'FAILED', goalAchieved: false, evidence: [], blockingReason: collected.failed, nextAction: 'Review the Codex failure before retrying' } };
  try {
    return { threadId, finalResponse: collected.finalResponse, result: parseResearchResultText(collected.finalResponse) };
  } catch (error) {
    return { threadId, finalResponse: collected.finalResponse, result: { status: 'FAILED', goalAchieved: false, evidence: [], blockingReason: error instanceof Error ? error.message : String(error), nextAction: 'Return a structured JSON result; text PASS is not accepted' } };
  }
}

type Collected = { threadId: string; finalResponse: string; failed?: string; timedOut?: false };
type TimedOut = { timedOut: true; threadId: string; finalResponse: string };

async function collect(streamed: Promise<{ events: AsyncIterable<ThreadEvent> }>, options: { job: ResearchJob; store: ResearchStore; onProgress?: (progress: { threadId?: string; eventType: string }) => Promise<void> }): Promise<Collected> {
  const stream = await streamed;
  let threadId = '';
  let finalResponse = '';
  let failed = '';
  for await (const event of stream.events) {
    if (event.type === 'thread.started') threadId = event.thread_id;
    await options.store.event({ jobId: options.job.id, type: event.type, threadId: threadId || undefined });
    await options.onProgress?.({ threadId: threadId || undefined, eventType: event.type });
    if ((event.type === 'item.completed' || event.type === 'item.updated') && event.item.type === 'agent_message') finalResponse = event.item.text;
    if (event.type === 'turn.failed') failed = event.error.message;
    if (event.type === 'error') failed = event.message;
  }
  return { threadId, finalResponse, failed };
}

function withTimeout(run: Promise<Collected>, ms: number): Promise<Collected | TimedOut> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => resolve({ timedOut: true, threadId: '', finalResponse: '' }), ms);
    run.then((value) => {
      clearTimeout(timer);
      resolve(value);
    }, (error: unknown) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}
