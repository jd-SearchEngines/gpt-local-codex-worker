# Advertising research runner V0

This branch adds an isolated controller around the existing GitHub task bus and Codex SDK. It is intended for later review of advertising research issues such as #21/#22; it does not claim that either issue has been executed.

## Boundaries

- Existing worker and its registry are unchanged. Research state/logs live under RESEARCH_HOME; the default is WORKER_HOME/research-v0.
- research-once lists the shared task bus but accepts only a locally authorized author, a research_job YAML mapping, and the exact local RESEARCH_PROJECT (default google-ads-strategy-agent-v1). It does not call ensureLabels.
- Dry-run is the default and only plans one eligible task. It does not claim the issue, update labels, comment, run Codex, use API/GPU/paid services, or start a daemon.
- Issue data is typed data, not a command channel. Shell, executable, permission, credential, token, secret, and API-key fields are rejected. Repo paths come only from the local registry.
- Codex execution, when explicitly enabled, retains workspace-write, approvalPolicy=never, existing worktree/remote/secret checks, and network disabled. EXPERIMENT/EVALUATION produce a blocked review request for a separate user-controlled executor.

## State and evidence

The controller persists READY -> RUNNING -> VALIDATING -> DONE/FAILED/BLOCKED -> NEXT. state.json is atomically replaced; events.jsonl records plans, heartbeats, thread ids, and results; each job has a local job.json and result.json. A lock file rejects duplicate instances. The Codex thread id is persisted on thread.started and subsequent events.

DONE requires a structured JSON result and at least one non-empty, verified: true evidence item. Text such as PASS, absent status, malformed JSON, unsafe artifact paths, and unverified evidence cannot succeed. Failures retry only within the job budget. Blocks requiring a human do not auto-retry. A verified but incomplete result may create one typed NEXT candidate; the candidate is locally re-authorized before execution.

## Dry-run and simulation

~~~bash
pnpm research:simulate
~~~

This deterministic test path exercises CODE -> EXPERIMENT -> EVALUATION -> NEXT and goal completion without credentials, network, GPU, or a repository checkout. The automated tests also cover failed rework, repeated failure, timeout, explicit block, budget exhaustion, unknown result, duplicate ids, recovery state, heartbeat, lock, and project filtering.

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

This V0 branch has not run a real GitHub task, real Codex research thread, API/GPU experiment, or issue #21/#22. It has not installed or started a LaunchAgent. Those require a separate review of the current advertising worktree and experiment interface, with user-controlled authorization and no overwrite of uncommitted work.
