# Advertising research runner V0

This branch adds an isolated controller around the existing GitHub task bus and Codex SDK. It is intended for later review of advertising research issues such as #21/#22; it does not claim that either issue has been executed.

## Boundaries

- Existing worker and its registry are unchanged. Research state/logs live under RESEARCH_HOME; the default is WORKER_HOME/research-v0.
- research-once lists the shared task bus but accepts only a locally authorized author, a research_job YAML mapping, and the exact local RESEARCH_PROJECT (default google-ads-strategy-agent-v1). It does not call ensureLabels.
- Dry-run is the default and only plans one eligible task. It does not claim the issue, update labels, comment, run Codex, use API/GPU/paid services, or start a daemon.
- Issue data is typed data, not a command channel. Shell, executable, permission, credential, token, secret, and API-key fields are rejected. Repo paths come only from the local registry.
- Codex execution, when explicitly enabled, retains workspace-write, existing worktree/remote/secret checks, and network disabled.
- EXPERIMENT dispatch is separately opt-in (`RDD_EXECUTION_ENABLED=true`) and requires locally configured `RDD_EXECUTOR_REGISTRY`, `RDD_PYTHON_EXECUTABLE`, and a dedicated clean worktree/branch pair in the local repo registry. It invokes only `python -m research.agentic_rl.rdd_executor --run-id <typed-id> --registry <local-registry> --execute` with `shell:false`; Issue content cannot select a path, executable, model, manifest, or training argument. Python resolves the run ID against the local manifest allowlist and pinned SHA-256.
- The child has a bounded timeout, receives a restricted environment, forwards progress heartbeats, and is terminated on timeout. Only a schema-valid, matching run result with COMPLETED state, positive effective updates, and a checkpoint digest is accepted as execution evidence. This does not establish model capability gain. EVALUATION uses the same local registry and is independently paired on public development data; neither route promotes a Champion.

## State and evidence

The controller persists READY -> RUNNING -> VALIDATING -> DONE/FAILED/BLOCKED -> NEXT. state.json is atomically replaced; events.jsonl records plans, heartbeats, thread ids, and results; each job has a local job.json and result.json. A lock file rejects duplicate instances. The Codex thread id is persisted on thread.started and subsequent events. Every research cycle also stores an `adaptive-rdd-v1` checkpoint with start/resume/next trigger, fixed RDD source hashes, bounded redacted excerpts, prior snapshot id, and changed source ids. `RDD_POLICY_ROOT` is an optional local read-only directory; when absent the worker resolves the project's configured research worktree/path. It captures `RESEARCH_DRIVEN_DEVELOPMENT.md`, `RDD_ENFORCEMENT.md`, `RESEARCH_RADAR.md`, `TECH_ADOPTION.md`, `REJECTED_METHODS.md`, STATUS, and EXPERIMENTS. Missing documents remain explicit, and the built-in RDD policy remains in the task prompt. Recovery re-reads sources and records changes without replacing the existing research state store.

DONE requires a structured JSON result and at least one non-empty, verified: true evidence item. Text such as PASS, absent status, malformed JSON, unsafe artifact paths, and unverified evidence cannot succeed. Failures retry only within the job budget. Blocks requiring a human do not auto-retry. A verified but incomplete result may create one typed NEXT candidate; the candidate is locally re-authorized before execution.

## Dry-run and simulation

~~~bash
pnpm research:simulate
~~~

This deterministic state-machine simulation exercises CODE -> EXPERIMENT -> EVALUATION -> NEXT without credentials, network, GPU, or a repository checkout. Executor contract tests use a fake child process and do not run training. The automated tests also cover failed rework, repeated failure, timeout, explicit block, budget exhaustion, unknown result, duplicate ids, recovery state, heartbeat, lock, and project filtering.

## Manual LaunchAgent example

Do not install this automatically. First review the repository, .env, local registry, RESEARCH_HOME, and the issue allowlist. Then copy the example plist to ~/Library/LaunchAgents/, replace placeholders, and load it only when a persistent local service is explicitly wanted:

~~~bash
cp docs/com.gpt-local-codex-worker.research-v0.plist.example ~/Library/LaunchAgents/com.gpt-local-codex-worker.research-v0.plist
launchctl bootstrap "gui/$(id -u)" ~/Library/LaunchAgents/com.gpt-local-codex-worker.research-v0.plist
launchctl kickstart -k "gui/$(id -u)/com.gpt-local-codex-worker.research-v0"
launchctl print "gui/$(id -u)/com.gpt-local-codex-worker.research-v0"
launchctl bootout "gui/$(id -u)/com.gpt-local-codex-worker.research-v0"
rm ~/Library/LaunchAgents/com.gpt-local-codex-worker.research-v0.plist
~~~

Keep RESEARCH_DRY_RUN=true for the first launch. The process is single-instance and bounded by the controller lock and job budgets. LaunchAgent restart can resume a persisted thread only after the source issue still matches the local policy; a changed/filtered source or incomplete validation remains locally blocked.

## Not yet measured

This branch has not run a real GitHub task, real Codex research thread, API/GPU experiment, or issue #21/#22. The RDD dispatcher and paired public-dev evaluation contracts are implemented, but no local registry/worktree has been enabled and no training or evaluation process was started. The LaunchAgent remains uninstalled and stopped.
