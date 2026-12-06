# gpt-local-codex-worker

Local Mac worker for a trusted GitHub Issue task bus. It polls a private task-bus repository, validates the author and task target against local policy, runs the task in the configured local repository with the official `@openai/codex-sdk`, then reports the result back to GitHub.

This project intentionally does not expose a remote shell, MCP gateway, web server, or arbitrary local path access.

## Quick start

```bash
pnpm install
cp .env.example .env
# edit .env with a GitHub token and local paths
pnpm build
pnpm worker:status
pnpm worker:once
pnpm worker
```

The local Codex CLI must already be installed and authenticated. The SDK runs a local Codex thread with `workspace-write` sandboxing. A task can only select a symbolic repository key from the local registry; it cannot provide a filesystem path.

## Task format

Create an Issue in the configured task bus with the `codex-ready` label:

```yaml
task_id: title-rl-001
target_repo: title-generation
base_branch: main
goal: |
  Inspect and fix the requested engineering issue.
acceptance:
  - relevant tests pass
  - changes are committed and pushed
constraints:
  - do not commit secrets
decision_required:
  - paid resources
```

The worker accepts only issues whose author is listed in `ALLOWED_TASK_AUTHORS`, and only repository aliases in `repos.json`. The worker uses one task at a time and transitions labels through `codex-running`, `codex-done`, `codex-blocked`, and `codex-failed`.

## Local registry

Create `~/.gpt-local-codex-worker/repos.json`:

```json
{
  "title-generation": {
    "path": "/Users/me/Projects/title-generation",
    "remote": "jd-SearchEngines/title-generation",
    "networkAccess": true
  }
}
```

The registry is local policy and is never read from the Issue. `networkAccess` is also local policy.

## Research runner V0

The research runner is a separate, opt-in layer for the advertising research queue. Existing `worker`, `worker:once`, and `WORKER_HOME/state.json` behavior is unchanged. V0 defaults to `RESEARCH_DRY_RUN=true`, uses `WORKER_HOME/research-v0` (or `RESEARCH_HOME`), never calls `ensureLabels`, and does not change GitHub labels or comments in dry-run mode.

Run a read-only inspection:

```bash
pnpm research:simulate
pnpm exec tsx src/cli.ts research-once
pnpm exec tsx src/cli.ts research-status
```

The task bus body must contain a typed `research_job` mapping. Only the locally configured author and exact `RESEARCH_PROJECT` are eligible; a normal `codex-ready` issue, another project, a duplicate id, or an issue with shell/credential/permission fields is ignored or rejected locally. The issue cannot provide a local path or command.

```yaml
research_job:
  id: ads-21-r1
  project: google-ads-strategy-agent-v1
  experiment_type: CODE # CODE | EXPERIMENT | EVALUATION | REVIEW
  goal: Produce a bounded, auditable review artifact.
  hypothesis: A typed review can produce reproducible evidence.
  expected_evidence:
    - a verified test artifact
  budget:
    max_iterations: 2
    max_retries: 1
    timeout_ms: 1800000
```

`EXPERIMENT` and `EVALUATION` are reviewable requests in V0; they do not run API/GPU/paid infrastructure. A non-dry-run `CODE` or `REVIEW` job uses Codex with `workspace-write`, no approval, no web search, and network disabled, after the existing registry/worktree safety checks. It records JSON state, JSONL events, heartbeat, thread id, result artifacts, blocking reason, and next action. A candidate next round is generated only from verified structured evidence; unknown output, missing evidence, timeout, budget exhaustion, or a human-required block fails closed.

For the state machine, recovery rules, and manual macOS LaunchAgent example, see [docs/research-v0.md](docs/research-v0.md) and [docs/com.gpt-local-codex-worker.research-v0.plist.example](docs/com.gpt-local-codex-worker.research-v0.plist.example). The plist is an example only: it is not installed, loaded, added to login items, or started by this repository.
