# Background helpers and portable memory

## Delegation

For independent work, give each helper an objective, a distinct scope and a way to check completion.
Keep dependent actions and edits to the same screen in sequence.
The parent chooses whether to delegate and reconciles the reports.

The optional `role` on `run_subagent` defaults to `general`.
The `researcher`, `planner` and `verifier` roles use a restricted set of inspection tools without connector access.
An `implementer` can make changes under existing approvals.
Roles do not select a provider or bypass model sharing consent.

Specialists return `outcome`, `summary`, `evidence`, `changes`, `caveats` and `blockers`.
Use `completed_with_caveats` for nonessential uncertainty, `completed` for a clean result, `requires_work` for a fixable failure and `blocked` for missing access.
Helpers dispatched by the same turn share a pending result turn.
Pi pauses after a batch consisting only of two or more successful helper assignments, including queued assignments.
Set `wait_for_results` to true for a single assignment that should pause, or false on any assignment to keep dispatching or doing independent work.
A mixed or failed batch leaves the parent active, as does a new steering message.
The executor waits for dispatch and card settlement before leasing it, including after a restart.
The model still controls the content of its answer and can create multiple artifacts during one turn.
A researcher may set `retryable` to true for a specific missing fact with another viable source.
One recovery pass per batch has a 20-call wrap-up threshold compared with 60 normally.
A newer user message, pinned helper model or disabled delegation prevents automatic recovery.
After a successful implementation the parent is prompted to request one independent verifier.
Repeated requests reuse that verifier.
A fixable verdict lets the parent correct the artifact under existing permissions and request one recheck.
For XLSX files, `read_file` returns stored cell contents, formulas and cached values in line ranges.
The reader does not run formulas, macros or links, interpret number formats or establish whether the cache is current.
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

## Mission control

Open Mission control from the expanded sidebar with two or more visible bots outside search.
It groups bots in the current roster by attention, work in progress and other states.
Selecting a bot opens its chat in the corresponding organization.
The open direct chat also contributes unanswered requests from its loaded messages.
Other chats show foreground status only, so a background helper can be waiting for approval even if its parent appears idle or queued.
Multiple revisions of the same page attached to one reply share one preview.
Earlier replies keep their own links.

## Measurement

Run `scripts/helper-performance.sql` on a private local database as a read-only operator to compare the latest 25 user turns.
It groups helper and result work with its initiating turn.
Compare parent, helper and result tokens separately from the input, cache and output breakdown.
The two breakdowns describe the same usage.
Post-dispatch counts cover parent answer and retrieval calls recorded after the last successful helper dispatch.
They can include useful independent work or delayed usage records.
Retrieval tokens cover entire model calls involving history tools, including any answer, so they do not measure stored memory size.
Use search and fetch errors to distinguish missing evidence from a slow synthesis.
Page saves count tool attempts, including unsuccessful ones.
A blank cost or token total indicates incomplete attribution.
Recorded USD estimates for subscriptions do not represent invoices.
Run the `memory-prospect-format` evaluation with a configured model to check whether a saved table preference survives a cleared conversation.

## Chat context

In ordinary owner chats, use `find_tool` and `use_tool` to access scheduling and settings tools on demand.
Voice calls retain their direct tools.
For user turns with both history tools and addressable messages, Pi can replace older messages with a navigation index when history exceeds the smaller of 8,192 estimated tokens and a quarter of the available input budget.
Explicit strategy settings, declared cache windows and checkpoint recovery retain their own policies.
The index points back to original messages and does not modify the saved chat.

## Checking changes against upstream

Keep the upstream branch separate from local changes.
Fetch with `git fetch upstream` and inspect `git log --oneline HEAD..upstream/main` before integrating changes on a test branch.
Recheck helper permissions, queue draining, review replay and memory round trips after integration.
See [agent verification](agent-verification.md) for the distinction between deterministic tests and live model comparisons.
