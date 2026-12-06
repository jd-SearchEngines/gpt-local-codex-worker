import { appendFile, mkdir, open, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { ResearchState } from './types.js';

export class ResearchStore {
  readonly statePath: string;
  readonly eventsPath: string;
  readonly lockPath: string;
  readonly jobsPath: string;

  constructor(readonly home: string) {
    this.statePath = path.join(home, 'state.json');
    this.eventsPath = path.join(home, 'events.jsonl');
    this.lockPath = path.join(home, 'worker.lock');
    this.jobsPath = path.join(home, 'jobs');
  }

  async initialize(): Promise<void> {
    await mkdir(this.jobsPath, { recursive: true, mode: 0o700 });
  }

  async readState(): Promise<ResearchState | undefined> {
    try {
      return JSON.parse(await readFile(this.statePath, 'utf8')) as ResearchState;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
      throw error;
    }
  }

  async writeState(state: ResearchState): Promise<void> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    const temporary = `${this.statePath}.${process.pid}.tmp`;
    await writeFile(temporary, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 });
    await rename(temporary, this.statePath);
  }

  async event(event: Record<string, unknown>): Promise<void> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    await appendFile(this.eventsPath, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, { mode: 0o600 });
  }

  async jobRecord(jobId: string, value: unknown): Promise<void> {
    const directory = path.join(this.jobsPath, jobId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(path.join(directory, 'job.json'), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  }

  async result(jobId: string, value: unknown): Promise<void> {
    const directory = path.join(this.jobsPath, jobId);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    await writeFile(path.join(directory, 'result.json'), `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
  }

  async hasJob(jobId: string): Promise<boolean> {
    try {
      await stat(path.join(this.jobsPath, jobId, 'job.json'));
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    }
  }

  async acquireLock(): Promise<() => Promise<void>> {
    await mkdir(this.home, { recursive: true, mode: 0o700 });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      let handle;
      try {
        handle = await open(this.lockPath, 'wx', 0o600);
        await handle.writeFile(`${JSON.stringify({ pid: process.pid, at: new Date().toISOString() })}\n`);
        await handle.close();
        handle = undefined;
      } catch (error) {
        await handle?.close();
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
        if (attempt === 0 && await removeDeadLock(this.lockPath)) continue;
        throw new Error('RESEARCH_WORKER_LOCKED: another research worker instance is active');
      }
      break;
    }
    let released = false;
    return async () => {
      if (released) return;
      released = true;
      await unlink(this.lockPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    };
  }
}

async function removeDeadLock(lockPath: string): Promise<boolean> {
  try {
    const lock = JSON.parse(await readFile(lockPath, 'utf8')) as { pid?: unknown };
    if (typeof lock.pid !== 'number' || !Number.isInteger(lock.pid)) return false;
    try {
      process.kill(lock.pid, 0);
      return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ESRCH') return false;
      await unlink(lockPath);
      return true;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return true;
    return false;
  }
}
