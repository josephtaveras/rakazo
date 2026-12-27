# Background helpers and portable memory

## Delegation

For independent work, give each helper an objective, a distinct scope and a way to check completion.
Keep dependent actions and edits to the same screen in sequence.
The parent chooses whether to delegate and reconciles the reports.

The optional `role` on `run_subagent` defaults to `general`.
The `researcher`, `planner` and `verifier` roles use a restricted set of inspection tools without connector access.
An `implementer` can make changes under existing approvals.
Roles do not select a provider or bypass model sharing consent.
For an unpinned researcher using automatic settings, Rakazo can use low reasoning effort and promote the provider's review model if it is already an approved main backup on the same account.
The original model then becomes the first fallback.
Explicit model and effort choices take precedence.

The parent and researchers on one executor can share identical authorized web reads for up to 60 seconds within the same task, space, user and bot.
Verifiers read independently.
A recovering search provider gets one probe while concurrent searches try other providers.

Specialists return `outcome`, `summary`, `evidence`, `changes`, `caveats` and `blockers`.
Use `completed_with_caveats` for nonessential uncertainty, `completed` for a clean result, `requires_work` for a fixable failure and `blocked` for missing access.
Helpers dispatched by the same turn share a pending result turn.
Pi pauses after a batch consisting only of successful helper assignments when there are multiple assignments or a single researcher, planner or verifier.
Set `wait_for_results` to true to pause for other single helpers or false to continue dispatching.
For a batch of restricted helpers, the parent also yields when it switches from dispatching to web or catalog lookups.
Once all helpers settle and a synthesis turn is queued, the parent yields after its current tool batch unless it has steering or pending work.
A mixed or failed batch leaves the parent active, as does a new steering message.
The executor waits for dispatch and card settlement before leasing it, including after a restart.
The model still controls the content of its answer and can create multiple artifacts during one turn.
A researcher may set `retryable` to true for a specific missing fact with another viable source.
One recovery pass per batch has a 20-call wrap-up threshold compared with 60 normally.
Pi also requests a final answer after 192,000 new tokens for general or implementation work, 96,000 for restricted helpers and 48,000 for restricted recovery.
These thresholds apply per helper after tool batches and count uncached input, cache writes and output.
Cached reads do not count and the final answer can exceed the threshold.
A shared soft threshold of 256,000 new tokens includes recorded parent, helper and synthesis usage.
Concurrent calls can overshoot the threshold.
Helpers retain the latest fetched page and can retrieve older pages beyond the 32 KiB working set with `read_tool_result`.
A newer user message, pinned helper model or disabled delegation prevents automatic recovery.
After a successful implementation the parent is prompted to request one independent verifier.
Repeated requests reuse that verifier.
A fixable verdict lets the parent correct the artifact under existing permissions and request one recheck.
When a task has a verifier or the caller sets `review_required`, `attach_file` requires a clean completed verdict and a matching digest from that verifier’s file read.
For text and workbook results, a single verifier run must receive every line of the redacted view of the same file version.
Pages may overlap or arrive out of order, but a cut line, a sample or an older digest without line coverage is insufficient.
A successful image preview for a vision model counts as a visual review input tied to the original bytes.
The preview may be resized or re-encoded and shows only the first frame, so it cannot establish pixel-level fidelity, animation or metadata accuracy.
Text-only responses and decode errors provide no image evidence.
A subsequent edit requires another review.
For XLSX files, `read_file` returns stored cell contents, hyperlink targets, formulas and cached values in line ranges.
It never follows those links automatically.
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

In ordinary owner chats, use `find_tool` and `use_tool` to access scheduling, settings, bot messaging, handoff and helper stop tools on demand.
Voice calls retain their direct tools.
For user turns with both history tools and addressable messages, Pi can replace older messages with a navigation index when history exceeds the smaller of 8,192 estimated tokens and a quarter of the available input budget.
Explicit strategy settings, declared cache windows and checkpoint recovery retain their own policies.
The index points back to original messages and does not modify the saved chat.

## Checking changes against upstream

Keep the upstream branch separate from local changes.
Fetch with `git fetch upstream` and inspect `git log --oneline HEAD..upstream/main` before integrating changes on a test branch.
Recheck helper permissions, queue draining, review replay and memory round trips after integration.
See [agent verification](agent-verification.md) for the distinction between deterministic tests and live model comparisons.
