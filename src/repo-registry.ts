import { access, readFile } from 'node:fs/promises';
import path from 'node:path';
import type { RepoConfig } from './types.js';

export async function loadRepoRegistry(file: string): Promise<Record<string, RepoConfig>> {
  const raw = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
  const registry: Record<string, RepoConfig> = {};
  for (const [alias, value] of Object.entries(raw)) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Invalid registry entry: ${alias}`);
    const entry = value as Record<string, unknown>;
    const repoPath = entry.path;
    const remote = entry.remote;
    if (typeof repoPath !== 'string' || !path.isAbsolute(repoPath)) throw new Error(`Registry path must be absolute: ${alias}`);
    if (typeof remote !== 'string' || remote.trim() === '') throw new Error(`Registry remote is required: ${alias}`);
    await access(repoPath);
    const researchWorktreePath = entry.researchWorktreePath;
    const researchBranch = entry.researchBranch;
    if ((researchWorktreePath === undefined) !== (researchBranch === undefined)) {
      throw new Error(`RDD worktree path and branch must be configured together: ${alias}`);
    }
    if (researchWorktreePath !== undefined && (typeof researchWorktreePath !== 'string' || !path.isAbsolute(researchWorktreePath))) {
      throw new Error(`RDD worktree path must be absolute: ${alias}`);
    }
    if (researchBranch !== undefined && (typeof researchBranch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(researchBranch))) {
      throw new Error(`RDD branch is malformed: ${alias}`);
    }
    if (researchWorktreePath) await access(researchWorktreePath);
    registry[alias] = { path: repoPath, remote, networkAccess: entry.networkAccess === true,
      researchWorktreePath: researchWorktreePath as string | undefined, researchBranch: researchBranch as string | undefined };
  }
  return registry;
}

export function resolveRepo(registry: Record<string, RepoConfig>, alias: string): RepoConfig {
  const repo = registry[alias];
  if (!repo) throw new Error(`REPO_NOT_REGISTERED: ${alias}`);
  return repo;
}
