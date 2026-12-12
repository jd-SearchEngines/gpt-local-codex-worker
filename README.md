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

`EXPERIMENT` is dispatched only when the local `RDD_EXECUTION_ENABLED=true` opt-in is set and the repository registry supplies a dedicated clean `researchWorktreePath` plus fixed `researchBranch`. The local `RDD_EXECUTOR_REGISTRY` and `RDD_PYTHON_EXECUTABLE` select the AdsAgent preregistration registry and MLX-capable interpreter. The task bus supplies only the run ID; the Python dispatcher resolves it through the local allowlist and a pinned manifest hash, with no issue-supplied command, path, or training configuration. Defaults remain disabled. A registered `EVALUATION` runs paired parent/candidate reports only on a separate public development-split file with matched settings; test/locked-test data are rejected and Champion promotion is disabled. The evaluation uses a lock and resumes only matching partial reports. A completed training/evaluation cycle is not itself a capability-improvement claim. A non-dry-run `CODE` or `REVIEW` job retains the existing Codex/worktree policy. Each research cycle now checkpoints an adaptive RDD snapshot in the existing `state.json`/`events.jsonl`: fixed policy/radar/adoption/status/experiment docs are hash-pinned, bounded excerpts are added to the Codex task context, and resume/next-cycle source changes are recorded. Set local `RDD_POLICY_ROOT` to the AdsAgent research checkout to load those documents; without it, the built-in RDD protocol is still supplied but external documents are explicitly marked unavailable. This is read-only and does not enable a worker or any experiment. All jobs record heartbeats, result evidence, blocking reason, and next action; unknown output, missing evidence, timeout, budget exhaustion, or a required safety gate fails closed.

For the state machine, recovery rules, and manual macOS LaunchAgent example, see [docs/research-v0.md](docs/research-v0.md) and [docs/com.gpt-local-codex-worker.research-v0.plist.example](docs/com.gpt-local-codex-worker.research-v0.plist.example). The plist is an example only: it is not installed, loaded, added to login items, or started by this repository.
