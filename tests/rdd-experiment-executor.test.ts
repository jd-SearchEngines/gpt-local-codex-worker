import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import test from 'node:test';
import type { ChildProcess } from 'node:child_process';
import { runRegisteredRddEvaluation, runRegisteredRddExperiment, type SpawnChild } from '../src/rdd-experiment-executor.js';
import type { RepoConfig } from '../src/types.js';

const repo: RepoConfig = {
  path: '/repo/source', remote: 'https://github.com/jd-SearchEngines/google-ads-strategy-agent-v1',
  researchWorktreePath: '/repo/rdd-clean', researchBranch: 'codex/research',
};
const baseConfig = { enabled: true, pythonExecutable: '/opt/mlx/bin/python', timeoutMs: 500 };
async function configFor(overrides: Record<string, unknown> = {}) {
  const folder = await mkdtemp(path.join(os.tmpdir(), 'rdd-worker-test-'));
  const registryPath = path.join(folder, 'registry.json');
  await writeFile(registryPath, JSON.stringify({ schema: 'adsagent.rdd-executor-registry.v1', repo_root: repo.researchWorktreePath,
    artifact_root: path.join(folder, 'artifacts'), models: {}, runs: { 'run-17': {} }, evaluations: { 'run-17.r2': {} } }));
  return { ...baseConfig, registryPath, ...overrides } as typeof baseConfig & { registryPath: string };
}

function childFixture(output: string, closeCode: number | null = 0) {
  const child = new EventEmitter() as ChildProcess & { stdout: PassThrough; stderr: PassThrough; exitCode: number | null; signalCode: NodeJS.Signals | null; kill: (signal?: NodeJS.Signals) => boolean };
  child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null; child.signalCode = null;
  child.kill = (signal?: NodeJS.Signals) => { child.signalCode = signal ?? 'SIGTERM'; child.exitCode = null; queueMicrotask(() => child.emit('close', null, child.signalCode)); return true; };
  queueMicrotask(() => {
    child.stdout.write(output);
    child.stdout.end(() => child.stderr.end(() => { child.exitCode = closeCode; child.emit('close', closeCode, null); }));
  });
  return child;
}

test('RDD executor calls only the fixed module with local run id and no shell', async () => {
  const config = await configFor();
  let observed: { command: string; args: string[]; options: { cwd: string; shell: false; env: NodeJS.ProcessEnv } } | undefined;
  const fakeSpawn: SpawnChild = ((command: string, args: string[], options) => {
    observed = { command, args, options };
    return childFixture(JSON.stringify({ schema: 'adsagent.rdd-dispatch-result.v1', run_id: 'run-17', status: 'COMPLETED', effective_updates: 3, checkpoint_sha256: 'a'.repeat(64) }) + '\n') as ChildProcess;
  }) as SpawnChild;
  const result = await runRegisteredRddExperiment({ runId: 'run-17', repo, config: { ...config }, spawnChild: fakeSpawn });
  assert.equal(result.status, 'DONE');
  assert.equal(result.evidence[0]?.verified, true);
  assert.match(result.evidence[0]?.summary ?? '', /not capability improvement/);
  assert.equal(observed?.command, config.pythonExecutable);
  assert.deepEqual(observed?.args.slice(0, 2), ['-m', 'research.agentic_rl.rdd_executor']);
  assert.equal(observed?.args.at(-1), '--execute');
  assert.equal(observed?.options.cwd, repo.researchWorktreePath);
  assert.equal(observed?.options.shell, false);
  assert.equal(observed?.options.env.GITHUB_TOKEN, undefined);
});

test('RDD executor fails closed when disabled, run id invalid, or worktree missing', async () => {
  const config = await configFor();
  assert.equal((await runRegisteredRddExperiment({ runId: 'run-17', repo, config: { ...config, enabled: false } })).blockingReason, 'RDD_EXECUTION_DISABLED');
  assert.equal((await runRegisteredRddExperiment({ runId: '../escape', repo, config })).blockingReason, 'RDD_RUN_ID_INVALID');
  assert.equal((await runRegisteredRddExperiment({ runId: 'run-17', repo: { ...repo, researchWorktreePath: undefined }, config })).blockingReason, 'RDD_WORKTREE_NOT_CONFIGURED');
});

test('RDD executor rejects mismatched result and failed/partial runs', async () => {
  const config = await configFor();
  const mismatch: SpawnChild = (() => childFixture(JSON.stringify({ schema: 'adsagent.rdd-dispatch-result.v1', run_id: 'other', status: 'COMPLETED' }) + '\n') as ChildProcess) as SpawnChild;
  assert.match((await runRegisteredRddExperiment({ runId: 'run-17', repo, config, spawnChild: mismatch })).blockingReason ?? '', /RDD_RESULT_INVALID/);
  const partial: SpawnChild = (() => childFixture(JSON.stringify({ schema: 'adsagent.rdd-dispatch-result.v1', run_id: 'run-17', status: 'PARTIAL', effective_updates: 1 }) + '\n') as ChildProcess) as SpawnChild;
  assert.match((await runRegisteredRddExperiment({ runId: 'run-17', repo, config, spawnChild: partial })).blockingReason ?? '', /RDD_PARTIAL/);
});

test('RDD executor terminates the child on timeout and never treats it as a successful run', async () => {
  const config = await configFor();
  let killed = false;
  const slow: SpawnChild = (() => {
    const child = new EventEmitter() as ChildProcess & { stdout: PassThrough; stderr: PassThrough; exitCode: number | null; signalCode: NodeJS.Signals | null; kill: (signal?: NodeJS.Signals) => boolean };
    child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.exitCode = null; child.signalCode = null;
    child.kill = (signal?: NodeJS.Signals) => { killed = true; child.signalCode = signal ?? 'SIGTERM'; queueMicrotask(() => child.emit('close', null, child.signalCode)); return true; };
    return child;
  }) as SpawnChild;
  const result = await runRegisteredRddExperiment({ runId: 'run-17', repo, config: { ...config, timeoutMs: 10 }, spawnChild: slow });
  assert.equal(killed, true);
  assert.equal(result.status, 'FAILED');
  assert.match(result.blockingReason ?? '', /RDD_TIMEOUT/);
});

test('RDD evaluator dispatch is registered, paired, and explicitly non-promoting', async () => {
  const config = await configFor();
  const registry = JSON.parse(await readFile(config.registryPath, 'utf8'));
  const outputDir = path.join(registry.artifact_root, 'evaluations', 'run-17.r2');
  let observedArgs: string[] = [];
  const fakeSpawn: SpawnChild = ((command: string, args: string[], options) => {
    assert.equal(command, config.pythonExecutable);
    assert.equal(options.shell, false);
    observedArgs = args;
    return childFixture(JSON.stringify({
      schema: 'adsagent.rdd-evaluation-result.v1', evaluation_id: 'run-17.r2', status: 'COMPLETED',
      decision: 'REGRESSION', parent_valid_rate: 0.75, candidate_valid_rate: 0.5, delta_valid_rate: -0.25,
      parent_report_sha256: 'a'.repeat(64), candidate_report_sha256: 'b'.repeat(64),
      reports: [path.join(outputDir, 'parent.json'), path.join(outputDir, 'candidate.json')],
      champion_promoted: false,
    }) + '\n') as ChildProcess;
  }) as SpawnChild;
  const result = await runRegisteredRddEvaluation({ evaluationId: 'run-17.r2', repo, config, spawnChild: fakeSpawn });
  assert.equal(result.status, 'DONE');
  assert.match(result.evidence[0]?.summary ?? '', /decision=REGRESSION/);
  assert.equal(observedArgs[1], 'research.agentic_rl.rdd_evaluator');
  assert.equal(observedArgs.at(-1), '--execute');
});

test('RDD evaluator refuses IDs absent from the local evaluation allowlist', async () => {
  const config = await configFor();
  const result = await runRegisteredRddEvaluation({ evaluationId: 'unregistered', repo, config });
  assert.equal(result.blockingReason, 'RDD_EVALUATION_REGISTRY_MISMATCH');
});
