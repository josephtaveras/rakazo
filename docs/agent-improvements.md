# Background helpers and portable memory

## Delegation

For independent work, give each helper an objective, a distinct scope and a way to check completion.
Keep dependent actions and edits to the same screen in sequence.
The parent chooses whether to delegate and reconciles the reports.

The optional `role` on `run_subagent` defaults to `general`.
The `researcher`, `planner` and `verifier` roles use a restricted set of inspection tools without connector access.
An `implementer` can make changes under existing approvals.
Roles do not select a provider or bypass model sharing consent.

Specialists return a JSON object with `outcome`, `summary`, `evidence`, `changes` and `blockers`.
The outcome is `completed`, `requires_work` or `blocked`.
After a successful implementation the parent is prompted to request one independent verifier.
Repeated requests reuse that verifier.
If an artifact is inaccessible, report the gap.
A missing verdict or a success verdict without evidence counts as blocked.
The model still decides whether to request review and whether the evidence is convincing.

## Capacity and continuation

`RAKAZO_MAX_PARALLEL_SUBAGENTS` defaults to four active helpers per bot.
Set `queue_if_busy` on a call to accept overflow up to 32 additional pending jobs.
A queued card appears as running until it settles.
An accepted job needs no resubmission.

Pass a finished helper card ID as `resume_from` to start a new helper with the previous report in the same chat, space, bot and user context.
This does not restore a browser session or replay actions.
Check external effects before retrying a write.

## Markdown memory

The Markdown adapter ranks exact paths before partial paths and content matches.
Search processes decrypted documents in pages of 50 and returns up to 50 matches.
The live chat retrieval system retains its own ranking.

Exports use ordinary paths for shared memory and `.rakazo-memory-v1/bot/<encoded bot ID>/<path>` for bot memory.
Shared paths beginning with the reserved prefix are escaped under `.rakazo-memory-v1/user/`.
Private member memory is excluded.
The archive contains plaintext and requires private storage.
Import buffers the batch, checks access to target bots and commits all files together.
Matching documents receive new revisions.
Bot IDs must exist in the destination space.

## Checking changes against upstream

Keep the upstream branch separate from local changes.
Fetch with `git fetch upstream` and inspect `git log --oneline HEAD..upstream/main` before integrating changes on a test branch.
Recheck helper permissions, queue draining, review replay and memory round trips after integration.
See [agent verification](agent-verification.md) for the distinction between deterministic tests and live model comparisons.
