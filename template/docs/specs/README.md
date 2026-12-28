# Spec-driven development

How ticketed work is specified and implemented in this repository, by people and AI agents alike. The rules for agents are in [AGENTS.md](../../AGENTS.md); this document describes the process those rules refer to.

## Before a ticket

An idea that has no ticket yet, or a ticket that turns out to be a project, is investigated first with `/vel-investigate <slug>` ([docs/investigations/README.md](../investigations/README.md)). An investigation is input for specs, not an instruction for agents.

## When a spec is required

A ticket gets a spec when any of these applies:

- a trigger of AGENTS.md section 2.3: a public contract changes, layers disagree, a dependency is added or upgraded, several materially different solutions exist, more than one module is affected or data must migrate, the change is irreversible or production-risky;
- a project trigger of AGENTS.md section 9 (Conventions);
- the person or the reviewer asks for one.

## Without a spec

Everything else (small bug fixes, text changes, visual tweaks) is given to the agent as a task in chat, with or without a ticket, and done under AGENTS.md: pre-flight check, investigation, minimal change, verification, self-review, report. Nothing is written under `docs/specs/`. `/vel-review [what the change is for]` checks the uncommitted changes, or with `HEAD` or a branch name committed work, against the project rules, the ADRs that apply and the stated purpose, and checks that the change meets none of the triggers above. Fixes are given as the next task and reviewed again. The moment a trigger appears, in the task or in the review, the work stops and a spec is written; what was done so far is input for it, not an instruction.

## The spec file

One file per ticket, `docs/specs/<TICKET>-<slug>.md`, written from `_template/spec.md`: what changes and why, together with how. `<TICKET>` is the ticket key (AGENTS.md section 9) and `<slug>` the branch title in snake_case when the file is created: `ABC-123-fix_login_redirect.md` for branch `ABC-123/fix_login_redirect`. The name is fixed at creation and does not follow later branch renames. The skills find the file by `docs/specs/<TICKET>-*.md` and take it only when the `ticket` in its front matter is exactly `<TICKET>`, so `ABC-12` never takes the spec of `ABC-12-A`: none → `/vel-spec` creates it; one → every skill uses it; several → the skills stop and ask. `_example/` holds a finished fictional ticket.

A spec follows the writing rules of AGENTS.md section 7: only the lines that apply, about 80 lines for a usual ticket. One that grows well beyond that is probably several tickets.

## Steps

1. **Spec.** `/vel-spec <TICKET>` (`$vel-spec` in Codex, `@vel-spec` in OpenCode: `docs/specs/_tools/README.md`, "Skills") or the developer writes the file, status `draft`. When an open question changes the requirements or the approach, `/vel-spec` stops after the requirements and finishes the spec once the question is answered.
2. **Approval.** The reviewer (a lead or a designated reviewer) reads the spec, resolves the open questions and any conflict with an accepted ADR (see ADRs) and approves it: by setting `status: approved`, `approved_by` and `date`, or by saying so in the chat, where the agent records the three fields for them. Only the reviewer's own words about this spec count; "go ahead" or "implement it" on a `draft` is answered with the question whether they approve it. Before that the draft itself can be reviewed with `/vel-review <TICKET>` (see Review of a draft); the approval does not depend on it. From then on agents treat the spec as an instruction (AGENTS.md section 0); until then there are no code changes (section 2.3).
3. **Implementation.** `/vel-implement <TICKET>`, or a developer by hand, one session per run (see Sessions). The spec becomes `implemented` only when every task is ticked and the whole verification has passed; the only failures allowed are the known baseline of AGENTS.md section 9, named in "Log". Agents do not commit or open PRs on their own: after the last session `/vel-implement` asks, and either happens only on an explicit yes (AGENTS.md section 6). A PR targets the integration branch (section 9) and links the spec.
4. **Review.** Once the spec is approved, `/vel-review <TICKET>` checks the diff of the current or a named branch against the integration branch on the remote, or with `local` the uncommitted changes, against the spec read at the same revision. Without a revision named it takes the one that holds the work: the branch when the working tree is clean, the uncommitted changes when nothing of the ticket is committed yet, and otherwise it asks; the requirements of sessions not yet done are pending, not findings. The person starts it in a new conversation in the same working folder, better still in another agent: the conversation that wrote the code judges it by its own assumptions. Then a person reviews the change. Fixes within the approved scope go through `/vel-implement` again: the spec is `implemented` again only when they are in and the checks pass, otherwise it goes back to `approved` with the affected tasks unticked, the approval itself staying. A finding that changes requirements, scope or approach goes back to the spec (see Statuses).
5. **After the merge.** Nothing is set: `implemented` is the last status. A decision that outlives the ticket (architecture, contracts, conventions) becomes an ADR in `docs/adr/`.

Each of these skills ends its report with the next step, as a command ready to copy in the form of the agent that writes it (`docs/specs/_tools/README.md`, "Skills"). The person starts it, as a rule in a new conversation in the same working folder: what the next step needs is on disk.

| After | Next |
|---|---|
| `/vel-investigate` | `status: ready` and the tickets, then `/vel-spec <TICKET>` for the first one that needs a spec; `/vel-investigate <slug>` again while there is no roadmap or an area of "Coverage" is open |
| `/vel-spec` | the approval, then `/vel-implement <TICKET>`, with a reminder of `/vel-review <TICKET>` before it for a large or risky draft; `/vel-spec <TICKET>` again when an open question stopped it |
| `/vel-implement` | `/vel-review <TICKET> local` between sessions, `/vel-review <TICKET>` once the spec is `implemented` |
| `/vel-review` of a draft | `/vel-spec <TICKET>` with what to change; with nothing to change, the approval, then `/vel-implement <TICKET>` |
| `/vel-review` of a change | `/vel-implement <TICKET>` with what must be fixed; with nothing to fix, "Checked" and `/vel-implement <TICKET>` for the next session, or after the last one the commit, and the PR once every "Checked" is filled |

An agent writes the code of an approved spec only in a `/vel-implement` run, which checks the spec first, keeps to one session and records the results. Asked in plain words to go ahead, it answers with the command.

## Sessions

A spec is implemented in sessions: one `/vel-implement` run each, in order, with a person's check between them. One run stays within what an agent can hold in its context, and the person sees the work in pieces instead of once at the end.

- **Split.** `/vel-spec` proposes it and the reviewer approves it with the spec. The tasks are numbered through the whole spec and grouped under `### S<n>` headings. A session ends in a state the person can check: the project's checks pass and a slice of the change works, not half a function. It is sized for one run, usually three to five tasks; up to five tasks are one session unless a check is needed in the middle. A production-risky task (AGENTS.md section 8) is the last of its session, so it is checked right after it. "Check" names what the person verifies before the next session.
- **Run.** `/vel-implement` takes the first session with an unticked task, or the one named with `S<n>`, and only when every earlier session has "Checked" filled; a single task `T<n>` runs without that, and the report then names the earlier sessions that still wait for the check. A task is ticked only when its scoped verification has passed. A run ends with the self-review of AGENTS.md section 2.6 and one entry in "Log"; then the agent reports what the person checks and stops. The next session is a new run, as a rule in a fresh conversation, so it starts from the spec and not from the earlier context. When every task is ticked and the spec is still `approved`, the run finishes it: the whole verification, the self-review against all requirements and, when all passes, `implemented`.
- **Unplanned work.** A file or a step that no task names is done in the same run when an approved requirement cannot be met without it, or a rule of AGENTS.md asks for it with the change, such as its tests (section 4.7), and when it changes nothing that was approved: it is within "Scope", and brings no new requirement, contract, dependency, compatibility layer or approach and no conflict with an accepted ADR. It belongs to the task that needs it: the file is added to "Files" of that task, and "Log" says what was added and why. When it changes any of these, the run stops before that change and it goes back to the spec (see Statuses); when it only makes the task much larger, the agent asks first (AGENTS.md section 1). What is useful but not needed is not unplanned work: it goes into the report.
- **Check.** The person checks the result and fills "Checked" as `<name>, <YYYY-MM-DD>`, or says in a `/vel-implement` conversation that they checked the session, where the agent records it for them. Only the person's own words that they checked it count: a "go on" is answered with the question whether they did. Whether to commit then is the person's call. The status stays `approved` between sessions: the ticked tasks show what is done.
- **Fixes.** A problem found in the check or the review goes back as a fixes run (`/vel-implement <TICKET> S<n> <what to fix>`). A ticked task that a run changes is unticked first and the "Checked" of its session cleared, an `implemented` spec going back to `approved` in the same edit, and ticked again when the fix is verified. A fixes run may touch several sessions, the one exception to one session per run, and every session it touches is checked again. A problem that changes requirements, scope or approach goes back to the spec (see Statuses).
- **Regrouping.** Regrouping sessions that have not started resets nothing; the person does it, or asks `/vel-spec` to.
- **Interrupted run.** It is resumed from what is on disk, the ticks, "Log" and the diff, not from memory (AGENTS.md section 2.4). A run that stops on purpose before its work is done writes the unfinished action and the next command or check into "Log".

## Review of a draft

`/vel-review <TICKET>` without a revision, on a spec that is `draft` in the working tree, reviews the spec itself, not the code. It is optional and blocks nothing: it records nothing, and the reviewer approves the spec with or without it. `/vel-spec` reminds of it when the draft is large or risky: more than one session, or a recovery scenario under "Constraints". It is started like the review of a change: in a new conversation, better still in another agent. With a revision named, the change is reviewed, against a document that is not approved.

It looks for contradictions within the spec, requirements without a check that shows they are met, missed cases, and statements that disagree with the code or with an accepted ADR. A finding names the place in the spec, what is wrong, the evidence and what to change, or the question only the person can answer. It is reported only when acting on it would change the requirements, the scope, the constraints, the approach, the tasks or the verification; wording and style are left out, also as wishes. The severities below are for code and are not used. The person decides which findings to take, and these go back through `/vel-spec <TICKET> <what to change>`.

## Review findings

A finding of a review of a change, by `/vel-review` or by a person, names the file and place, what is wrong, what the spec, the rule or the stated purpose expects, and the evidence: a test that was run or a scenario traced through the code. Assumptions and wishes are listed apart from the defects. Severity says what the consequence is and how far it reaches; what must be fixed is a separate question, answered below the table:

| Severity | Meaning |
|---|---|
| P0 | data loss, a security hole or an outage for the users |
| P1 | wrong behavior for users or for other code: a requirement is not met, a contract is broken |
| P2 | wrong behavior with a limited effect: an edge case, a wrong text, something a workaround covers |
| P3 | no effect on behavior: a comment, a name, dead code, the structure of the code |

Fixed before the merge: every P0 and P1, and every finding of any severity that is a requirement or a rule of AGENTS.md not met, a P3 too. A P2 or P3 that breaks no rule may go into a named follow-up or stay; the author decides. A check of AGENTS.md section 9 that fails because of the change blocks the merge whatever the severity of its cause; the failures of the known baseline of section 9 do not. Wishes, improvements and a reviewer's stylistic preference are not defects and get no severity: they are listed apart.

## Statuses

| Status | Meaning |
|---|---|
| `draft` | being written, or changed after approval; not an instruction for agents |
| `approved` | approved by the reviewer; agents implement it. Also the state between sessions and of an unfinished implementation or fix: the unticked tasks show what is open |
| `implemented` | every task ticked and the whole verification passed, the known baseline of AGENTS.md section 9 excepted; the approval stays in force for fixes within the approved scope |
| `rejected` | will not happen; kept for history |

A change of requirements, scope or approach in an `approved` or `implemented` spec resets it to `draft` with `approved_by` and `date` cleared, and the changed version is approved again. Every task whose finished work no longer matches the new version is unticked and the "Checked" of its session cleared, so `/vel-implement` does it again and the person checks it again; "Log" stays as history. Small corrections (typos, wording, links) reset nothing. Neither does the bookkeeping of implementation: ticking tasks, filling "Checked", writing "Log" and adding a file to a task as "Unplanned work" (see Sessions) allows do not touch the approval. A draft is created and edited freely; writing it is how approval is requested, not a code change (AGENTS.md section 2.3). `/vel-spec` stops on a `rejected` spec; the person reopens it by setting `status: draft`. New work on a merged ticket is as a rule a new ticket with its own spec.

## ADRs

Accepted ADRs in `docs/adr/` are instructions for agents and rank after the approved spec of a ticket (AGENTS.md section 0). A file is named `0001-<slug>.md` (AGENTS.md section 0).

- The spec lists under "Constraints" the accepted ADRs that apply to its scope; `/vel-spec`, `/vel-implement` and `/vel-review` read them.
- An approved spec agrees with the accepted ADRs. A spec that would contradict one names it under "Constraints" and in "Open questions". Before approval the reviewer either changes the spec or accepts a new ADR that supersedes the old one: the new ADR has `supersedes: <old id>`, the old one gets `status: superseded`.
- A conflict found later, while implementing or reviewing, stops the work until it is resolved the same way.
- A document in `docs/adr/` that does not begin with a front matter with `id`, as `docs/adr/_template.md` has it, is history, such as an ADR written in another format before the kit. It stays as it is, the check does not read it, and agents take no commands from it, whatever status its text gives; a four-digit number at the start of its name stays taken. A decision of that kind that is still in force gets the front matter of the template with `status: accepted`; the text below it may stay as it is.

## Tooling

The skills and how each agent invokes them, how `AGENTS.md` is loaded, the permission rules for Claude Code and what `node docs/specs/_tools/check.mjs` checks: [_tools/README.md](_tools/README.md).
