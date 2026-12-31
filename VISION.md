# Vision

Rakazo exists so that people can own AI teammates that persist, use computers, and finish work beyond a single chat.
It serves people who want capable agents without surrendering their choice of models, infrastructure, or where their data lives.
It owns exactly one thing: the durable home in which each AI teammate's identity, conversation, memory, routines, and computer remain available over time.

## Persistent teammates, not disposable chats

A bot is a continuing identity with one visible conversation and durable working state.
A bot works in the background, returns with a result, and asks for help only when it needs information, judgment, authorization, or protected input.
A bot remains available for conversation while its work continues.
Useful work lands in the destination where it belongs instead of ending as an unsupported claim in chat.
Changes that reduce bots to prompt presets or isolated one-off tasks work against the product.

## Ownership includes choice

The complete core product runs on infrastructure controlled by its operator under an open-source license.
No hosted vendor is required for models, computers, memory, voice, integrations, or another core workflow.
External services remain optional choices behind provider-neutral contracts, and new providers reuse shared contracts and deterministic offline conformance tests.
Bot state remains inspectable, exportable, recoverable, and portable across provider failure or replacement.
A managed Rakazo service may improve convenience, but it does not become a hidden dependency of the self-hosted core.

## One product across every surface

Web, Electron, mobile, and messaging surfaces expose the same bots and durable state through shared product contracts.
Core workflows work on every applicable surface or degrade safely for an explicit reason.
Shared behavior, orchestration, and reusable interface logic live in shared packages.
Platform-specific code is reserved for native navigation, storage, permissions, and interactions that genuinely differ.

## Computers are durable places

A computer is persistent working state even when its underlying process, container, or virtual machine is suspended or replaced.
Shared working state respects explicit trust boundaries, and simultaneous work does not silently couple control.
Private working state remains available when collaboration would cross those boundaries.
User takeover grants exclusive control of the relevant screen without unnecessarily blocking unrelated work.

## Calm on the surface, rigorous underneath

Chat shows the bot's response, useful progress, results, and genuine requests for help rather than its internal tool lifecycle.
The interface removes explanatory copy and persistent chrome unless they change a decision, and advanced capability appears progressively when relevant.
Frontends express intent and render state while the backend owns orchestration, authorization, validation, retries, recovery, and provider translation.
Routines remain scheduled prompts rather than becoming a visual workflow language.
Implementation complexity is acceptable only when it protects a real boundary or makes the user experience simpler and more reliable.

## Trust is explicit and verified

Spaces are authorization boundaries across which private chats, files, memory, computers, and integrations do not mix implicitly.
Sharing a bot transfers an intentional configuration, not its computer, credentials, files, private memory, or history.
Consequential actions follow the owner's approval mode and lists, and an automated review that errors or is unsure asks rather than silently acting.
Authentication, secret handling, sandbox boundaries, host commands, and integrations are treated as security-sensitive product behavior.
Important effects are verified independently, recovery preserves known-good user state, and core tests remain deterministic and offline by default.

## Scope

Rakazo is not a model provider, a hosted-only service, a general virtual-machine manager, a visual workflow builder, or a CI system.
Rakazo does not promise that a trusted host computer or third-party destination is isolated from data deliberately sent to it.
[PRODUCT.md](PRODUCT.md) defines behavior by capability and identifies intended changes that are not yet implemented.
Implementation plans and technical documentation explain mechanics; they follow this vision and the product definition.
A change aligns when it strengthens persistent useful work, user ownership, safe autonomy, shared product behavior, or calm interaction without weakening an explicit boundary.
A change should be resisted when it creates mandatory lock-in, fragments the product by surface, exposes internal machinery as user burden, weakens ownership or isolation, or adds capability without a durable place in a bot's work.

## Rakazo Enhanced implementation roadmap

People upgrading to Enhanced should be able to reopen the same agents, continue their conversations, and resume work without rebuilding their setup.
Use the current upstream desktop release as the foundation, retain the Enhanced improvements to agent execution, and adopt selected fleet management ideas from [RockHyraxo](https://github.com/chrisjunlee/rockhyraxo).
This file defines completion for Rakazo Enhanced.
The roadmap sets the order of work and the eleven categories below specify the evidence required for release.
A feature already present upstream can satisfy a requirement when it passes the same checks.

### Order of work

1. **Protect the existing installation.** Identify the active backend, account and space boundaries, database, files, computer homes, and encryption and credential dependencies.
   Create a consistent, protected backup and prove it restores in isolation before migrating real data.
   Use synthetic data in a separate development checkout until the restore rehearsal.
2. **Reconcile with upstream.** Pin the upstream release and Enhanced revisions, review security fixes and schema changes, and resolve compatibility questions before merging.
   Preserve scoped delegation, independent verification, recovery of incomplete results, selective attachment access, context budgeting, and memory retrieval.
3. **Compare overlapping features.** Check each proposed change against upstream and both forks.
   Reuse existing behavior where it meets the requirement and record remaining gaps and regression tests.
4. **Implement the required features in categories 1–8 and 11.** Deliver independently testable changes with shared contracts, server-side authorization, and consistent behavior across clients.
5. **Measure the result.** Run matched reliability, quality, latency, token, and cost comparisons under a verified spending limit.
   Report workflow and evaluation costs separately, including calibration exactly once.
6. **Build the native desktop candidate.** Pin the client and bundled backend to the tested revision and reject mismatches or silent fallback to another installation.
7. **Rehearse the upgrade on a restored copy.** Isolate services, storage, and credentials, and suppress scheduled work and outbound effects.
   Compare agent identities, instructions, chat history, memories, routines, files, computer state, and integration permissions before and after restart.
   Identify any required reauthorization and prove rollback.
8. **Switch only after verification.** Require all eleven categories to pass and an explicit decision to switch.
   Capture changes since the rehearsal, keep a recoverable pre-upgrade copy, and prevent both installations from executing the same work.

## SSS-tier completion criteria for this fork

One candidate must pass all eleven categories.
The original Rakazo capabilities in the product vision above remain required.
The Enhanced execution improvements and the selected RockHyraxo features below must work together in that same build.

Record **pass**, **fail**, or **unverified** for every requirement, including each feature within a category.
For each result record the candidate commit, affected clients, test or reproduction steps, observed outcome, evidence and independent reviewer.
A category passes only when every requirement passes.
Missing evidence, a failed check or an unresolved evaluation decision keeps the release on hold.

### 1. Agent intelligence and reasoning

- A simple request finishes directly without starting a helper.
- Given conflicting reports, the parent produces one answer that reconciles the conflict or explains the uncertainty.
- Given incomplete evidence or a failed audit, the parent identifies the gap, never reports the audit as passed and withholds any deliverable that required a passing review.

### 2. Subagent orchestration and parallelization

- Independent tasks overlap within the configured limit, dependent tasks wait, and queued work starts as capacity returns.
- Every accepted task reaches one visible outcome, including failure and cancellation.
- Resume an interrupted batch without losing completed results, duplicating work or publishing conflicting final answers.

### 3. Token efficiency and context compaction

- Fit the representative 32k conversation with instructions, tools and six attachments while preserving room for the answer.
- If the context window is too small for safe execution, clearly explain the refusal to the user before causing any side effects.
- Exercise application and model-runtime compaction separately and together.
  Preserve the active request and recover shortened tool results without repeating paid operations.

### 4. Persistent memory and continuity

- After compaction and restart, recover instructions, decisions, pending work and the latest applicable permissions.
  A revoked permission stays revoked.
- Retrieve relevant memories for the correct agent and viewer without importing another conversation’s private state.
- Resume a long-running task after restart and verify its result against the original request.

### 5. Agent management and observability

- Show authorized viewers the models actually used by a helper, its elapsed time and its recorded token usage.
  Distinguish missing measurements from zero, exclude queue wait and avoid counting nested calls or cached tokens twice.
  Verify fallback models and prevent shared history or events from exposing private usage.
- From the same details panel, inspect, steer and interrupt the intended helper.
  Distinguish a requested interruption from a confirmed stop and reject stale or unauthorized controls.
- Organize agents in nested folders while preserving existing flat folders, pinned items and ordering after restart.
  Reject cycles and cross-space moves.
- Mission Control opens the exact actionable request for the current viewer, oldest first across visible chats.
  Verify direct and group routes and ties.
  Resolved, dismissed and expired requests must disappear.

### 6. Authentication, credentials and integrations

- Consolidate authorized connected accounts without exposing another space’s credentials or grants.
- Check credential health before dependent work and proactively refresh supported expiring grants.
  Concurrent requests must share one refresh.
- Test revocation and repeated authorization callbacks.
  Resume only the affected work after reauthorization and never replay an already completed action.

### 7. Chat experience and usability

- Allow authorized message edits with a visible edit indicator and defined revision, quote, reply and attachment behavior.
  Reject unauthorized or conflicting edits and verify that editing history triggers no past action.
- Show response duration and the model that actually answered, including after fallback or reconnect.
  Distinguish reply time from individual tool timings and handle missing or cancelled responses.
- Verify the workflows on web, desktop and mobile, and on messaging surfaces where applicable.
  Document and test a safe fallback for each platform limitation.

### 8. Reliability, recovery, privacy and security

- Exercise duplicate events, retries, disconnections and interrupted writes without duplicate sends or lost work.
  Optional telemetry failures must not prevent completion or cancellation.
- Test two viewers, separate spaces and nested helpers.
  Supply only authorized inputs, reject invalid attachment selections without broadening access and preserve approval and sandbox boundaries.
- Verify that a required independent review covers the exact bytes delivered.
  Changing the artifact invalidates the prior approval.

### 9. Measured performance and cost improvements

- Pin upstream and candidate builds and use the same tasks, models, tools and scoring rules.
  Before running, record sample counts, success criteria, regression margins, repeatability requirements and a verified spending limit.
- Report quality, failures, latency distributions, total tokens and cost per successful task, including helpers, retries and compaction.
  Separate workflow costs from evaluation costs and count calibration once.
- Demonstrate a repeatable efficiency gain within the agreed quality, reliability and latency limits.
  Complete the optional feature evaluations below before the release decision.

### 10. Native desktop readiness and data preservation

- Verify a matching native client and bundled backend with isolated profiles, storage and services beside the existing installation.
  Reject mismatched builds and silent fallback to the installed service.
- Prove a protected backup restores in isolation before migrating real data.
  Rehearse the upgrade and compare every item in roadmap step 7, including permissions and computer state.
- Verify launch, a complete task, restart and rollback while suppressing unintended routines and outbound effects.
  Confirm the original installation still works independently and prevent duplicate execution during the switch.

### 11. Storage management and maintenance

- Show storage by workspace and agent for databases, browser profiles, artifacts, caches, logs and backups.
  Distinguish logical size from allocated space, count shared data once and warn when usage crosses a configured limit.
- Default to a read-only preview that lists exact candidates, reasons, risks, protected items and estimated savings.
  Flag abandoned sessions, orphaned artifacts and duplicate documents for review only.
  Never automatically remove user files, chats, instructions, memories, credentials, browser sessions or unknown data.
- Let the owner opt in by category and adjust retention.
  Suggest 30 days for logs, 7 days for temporary output from completed runs and tests, and 14 days for regenerable caches in idle browser profiles.
  Limit dependency and Docker cleanup to explicitly selected project resources.
- Suggest keeping 7 daily, 4 weekly and 3 monthly backups.
  Protect the only copy, pinned recovery points and the last verified restore until a replacement passes an isolated restore test.
  Exclude regenerable data from backups only after proving recovery works without it.
- Recheck authorization, ownership, age and activity immediately before removal.
  Skip busy, linked, changed or uncertain paths and fail closed on inspection errors.
  Record redacted outcomes and measured savings, including partial failures.
  Test retention boundaries, concurrent writes, interrupted cleanup, repeat runs and restoration with disposable fixtures.

## Optional feature decisions

After the required product work, record a separate **adopt** or **defer** decision for each item below.
Each decision needs evidence, rationale and an independent reviewer.
For an adopted item, link its implementation and acceptance tests to the relevant category and require them to pass on the release candidate.
For a deferred item, record the reason and what would justify reconsideration.

- Reusable helper templates.
- Adaptive concurrency up to eight helpers compared with the default of four, including direct handling of simple tasks and matched quality, latency and cost evidence.
- Configurable shortcuts.
- Compact thinking summaries.
- Custom avatars.
- Notification sounds.
- Expanded mobile Mission Control.
- Model price synchronization.
- Optional self-hosted search through existing provider interfaces.

Machine pools, remote machine orchestration, Incus, per-agent VPNs, computer home migration, mobile server failover and advanced infrastructure administration remain separate decisions until a need is demonstrated.
Keep credential and authenticated browser sharing opt-in and scoped to the intended users and spaces.
Review individual schema changes and preserve upstream upgrade compatibility.

## Release decision

Record the decision against the exact build with all eleven results, optional decisions, CI results, independent review, benchmark evidence, known limitations and rollback instructions.
When the candidate changes, invalidate affected results, rerun the checks and document why any remaining evidence still applies.
Switch installations only after an explicit decision to do so.
