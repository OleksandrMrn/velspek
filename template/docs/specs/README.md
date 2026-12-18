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

1. **Spec.** `/vel-spec <TICKET>` (`$vel-spec` in Codex, `@vel-spec` in OpenCode: "Tooling") or the developer writes the file, status `draft`. When an open question changes the requirements or the approach, `/vel-spec` stops after the requirements and finishes the spec once the question is answered.
2. **Approval.** The reviewer (a lead or a designated reviewer) reads the spec, resolves the open questions and any conflict with an accepted ADR (see ADRs) and approves it: by setting `status: approved`, `approved_by` and `date`, or by saying so in the chat, where the agent records the three fields for them. Only the reviewer's own words about this spec count; "go ahead" or "implement it" on a `draft` is answered with the question whether they approve it. From then on agents treat the spec as an instruction (AGENTS.md section 0); until then there are no code changes (section 2.3).
3. **Implementation.** `/vel-implement <TICKET>`, or a developer by hand, one session per run (see Sessions). The spec becomes `implemented` only when every task is ticked and the whole verification has passed; the only failures allowed are the known baseline of AGENTS.md section 9, named in "Log". Agents do not commit or open PRs on their own: after the last session `/vel-implement` asks, and either happens only on an explicit yes (AGENTS.md section 6). A PR targets the integration branch (section 9) and links the spec.
4. **Review.** `/vel-review <TICKET>` checks the diff of the current or a named branch against the integration branch on the remote, or with `local` the uncommitted changes, against the spec read at the same revision. Without a revision named it takes the one that holds the work: the branch when the working tree is clean, the uncommitted changes when nothing of the ticket is committed yet, and otherwise it asks; the requirements of sessions not yet done are pending, not findings. The person starts it in a new conversation in the same working folder, better still in another agent: the conversation that wrote the code judges it by its own assumptions. Then a person reviews the change. Fixes within the approved scope go through `/vel-implement` again: the spec is `implemented` again only when they are in and the checks pass, otherwise it goes back to `approved` with the affected tasks unticked, the approval itself staying. A finding that changes requirements, scope or approach goes back to the spec (see Statuses).
5. **After the merge.** Nothing is set: `implemented` is the last status. A decision that outlives the ticket (architecture, contracts, conventions) becomes an ADR in `docs/adr/`.

Each skill ends its report with the next step, as a command ready to copy in the form of the agent that writes it ("Tooling"). The person starts it, as a rule in a new conversation in the same working folder: what the next step needs is on disk.

| After | Next |
|---|---|
| `/vel-investigate` | `status: ready` and the tickets, then `/vel-spec <TICKET>` for the first one that needs a spec; `/vel-investigate <slug>` again while there is no roadmap or an area of "Coverage" is open |
| `/vel-spec` | the approval, then `/vel-implement <TICKET>`; `/vel-spec <TICKET>` again when an open question stopped it |
| `/vel-implement` | `/vel-review <TICKET> local` between sessions, `/vel-review <TICKET>` once the spec is `implemented` |
| `/vel-review` | `/vel-implement <TICKET>` with what must be fixed; with nothing to fix, "Checked" and `/vel-implement <TICKET>` for the next session, or after the last one the commit, and the PR once every "Checked" is filled |

An agent writes the code of an approved spec only in a `/vel-implement` run, which checks the spec first, keeps to one session and records the results. Asked in plain words to go ahead, it answers with the command.

## Sessions

A spec is implemented in sessions: one `/vel-implement` run each, in order, with a person's check between them. One run stays within what an agent can hold in its context, and the person sees the work in pieces instead of once at the end.

- **Split.** `/vel-spec` proposes it and the reviewer approves it with the spec. The tasks are numbered through the whole spec and grouped under `### S<n>` headings. A session ends in a state the person can check: the project's checks pass and a slice of the change works, not half a function. It is sized for one run, usually three to five tasks; up to five tasks are one session unless a check is needed in the middle. A production-risky task (AGENTS.md section 8) is the last of its session, so it is checked right after it. "Check" names what the person verifies before the next session.
- **Run.** `/vel-implement` takes the first session with an unticked task, or the one named with `S<n>`, and only when every earlier session has "Checked" filled; a single task `T<n>` runs without that, and the report then names the earlier sessions that still wait for the check. A task is ticked only when its scoped verification has passed. A run ends with the self-review of AGENTS.md section 2.6 and one entry in "Log"; then the agent reports what the person checks and stops. The next session is a new run, as a rule in a fresh conversation, so it starts from the spec and not from the earlier context. When every task is ticked and the spec is still `approved`, the run finishes it: the whole verification, the self-review against all requirements and, when all passes, `implemented`.
- **Check.** The person checks the result and fills "Checked" as `<name>, <YYYY-MM-DD>`; whether to commit then is the person's call. The status stays `approved` between sessions: the ticked tasks show what is done.
- **Fixes.** A problem found in the check or the review goes back as a fixes run (`/vel-implement <TICKET> S<n> <what to fix>`). A ticked task that a run changes is unticked first and the "Checked" of its session cleared, an `implemented` spec going back to `approved` in the same edit, and ticked again when the fix is verified. A fixes run may touch several sessions, the one exception to one session per run, and every session it touches is checked again. A problem that changes requirements, scope or approach goes back to the spec (see Statuses).
- **Regrouping.** Regrouping sessions that have not started resets nothing; the person does it, or asks `/vel-spec` to.
- **Interrupted run.** It is resumed from what is on disk, the ticks, "Log" and the diff, not from memory (AGENTS.md section 2.4). A run that stops on purpose before its work is done writes the unfinished action and the next command or check into "Log".

## Review findings

A finding of a review, by `/vel-review` or by a person, names the file and place, what is wrong, what the spec, the rule or the stated purpose expects, and the evidence: a test that was run or a scenario traced through the code. Assumptions and wishes are listed apart from the defects. Severity says what the consequence is and how far it reaches; what must be fixed is a separate question, answered below the table:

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

A change of requirements, scope or approach in an `approved` or `implemented` spec resets it to `draft` with `approved_by` and `date` cleared, and the changed version is approved again. Every task whose finished work no longer matches the new version is unticked and the "Checked" of its session cleared, so `/vel-implement` does it again and the person checks it again; "Log" stays as history. Small corrections (typos, wording, links) reset nothing. Neither does the bookkeeping of implementation: ticking tasks, filling "Checked" and writing "Log" do not touch the approval. A draft is created and edited freely; writing it is how approval is requested, not a code change (AGENTS.md section 2.3). `/vel-spec` stops on a `rejected` spec; the person reopens it by setting `status: draft`. New work on a merged ticket is as a rule a new ticket with its own spec.

## ADRs

Accepted ADRs in `docs/adr/` are instructions for agents and rank after the approved spec of a ticket (AGENTS.md section 0). A file is named `0001-<slug>.md` (AGENTS.md section 9).

- The spec lists under "Constraints" the accepted ADRs that apply to its scope; `/vel-spec`, `/vel-implement` and `/vel-review` read them.
- An approved spec agrees with the accepted ADRs. A spec that would contradict one names it under "Constraints" and in "Open questions". Before approval the reviewer either changes the spec or accepts a new ADR that supersedes the old one: the new ADR has `supersedes: <old id>`, the old one gets `status: superseded`.
- A conflict found later, while implementing or reviewing, stops the work until it is resolved the same way.

## Tooling

- **Skills.** `npx velspek` writes the skills `vel-spec`, `vel-implement`, `vel-review` and `vel-investigate` from one source into the folder of each agent chosen at `init`; the choice is recorded under `tools` in `.velspek.json` and changed with `npx velspek update --tools <list>`. A skill changed locally is kept and reported, and no longer follows the kit.

  | Agent | The kit writes to | The agent also reads | A skill is invoked as |
  |---|---|---|---|
  | Claude Code | `.claude/skills/` | | `/vel-spec <TICKET>` |
  | Codex | `.agents/skills/` | `.github/skills/` in its experimental integration in VS Code | `$vel-spec <TICKET>`, or picked from `/skills` |
  | Cursor | `.agents/skills/` | `.cursor/skills/`, `.claude/skills/`, `.codex/skills/` | `/vel-spec <TICKET>` |
  | OpenCode 2.0.23 or later | `.agents/skills/` | `.opencode/skills/`, `.claude/skills/` | `@vel-spec <TICKET>` |
  | GitHub Copilot in VS Code | `.github/skills/` | `.claude/skills/`, `.agents/skills/` | `/vel-spec <TICKET>` |

  The documents of the kit write the Claude Code form, `/vel-spec`; read it as the form of your agent. An agent that reads two of the folders the kit wrote finds a skill twice: some list it twice, others take one copy by its name (OpenCode prefers `.agents/skills/`, and the `/` menu of VS Code shows one entry). The copies are identical, so either runs the same; a copy changed locally is not, and which one runs is up to the agent.
- **Explicit invocation.** A skill runs only when a person invokes it. Agents read their folders whichever agents were chosen, so every copy says so in both forms: `disable-model-invocation: true` in its front matter, which Claude Code, Cursor, OpenCode 2.0.23 or later and Copilot act on, and `agents/openai.yaml` next to it, from which Codex takes the same. An older OpenCode does not, and may run a skill on its own. An agent outside this list that reads one of the folders has only the sentence in the description of the skill to go by.
- **`AGENTS.md`.** Codex, Cursor and OpenCode read it natively, and Copilot reads it or `.github/copilot-instructions.md`. Codex caps the combined size of `AGENTS.md` files at 32 KiB by default and leaves out the rest; with Codex among the agents, `npx velspek` warns when the `AGENTS.md` it leaves is larger. After installing the kit, open a new session and ask the agent which rule files it has loaded.
- **`AGENTS.md` in Claude Code.** Claude Code reads `AGENTS.md` itself only when there is no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the working directory or above it, and not in every version and setup ([docs](https://code.claude.com/docs/en/memory#when-claude-code-reads-agents-md)). After installing the kit, open a new session and check: it prints `AGENTS.md loaded: <path>` at the start, and `/memory` lists the file. If it is not read, import it: a tracked `CLAUDE.md` next to `AGENTS.md` whose first line is `@AGENTS.md`, or the same line in an untracked `CLAUDE.local.md` for you only.
- **Permissions.** The kit ships permission rules for Claude Code only: shared ones in `.claude/settings.json`, personal overrides in the untracked `.claude/settings.local.json`. In the other agents AGENTS.md sections 6 and 8 hold without such a net. The deny rules cover the usual forms of force pushes, pushes to `main`, branch deletion, `reset --hard`, `commit --amend`, `rebase`, `clean`, `rm -rf` and reads of `.env` files. They match the command text ([docs](https://code.claude.com/docs/en/permissions#bash)), so they are a safety net for the commands an agent usually writes, not a protection boundary: they do not catch `git push` with no refspec while `main` is checked out, git started another way (`git -C <dir> push`, `sh -c '…'`, aliases), combined short flags such as `-uf`, or other commands with a similar effect (`git restore`, `git stash drop`, `rm -r`). Protected branches need branch protection on the remote; limits on files and network need sandboxing. For each protected branch of AGENTS.md section 9 other than `main`, add the same rules as for `main`.
- **Check.** `node docs/specs/_tools/check.mjs` (Node 18 or later, no dependencies) prints every problem and exits with 1, or prints `ok`; `/vel-spec`, `/vel-implement` and `/vel-investigate` run it before they report, and `/vel-implement` also before it changes anything, where a problem, or a check that cannot be run, stops it; `/vel-spec <TICKET>` puts the spec right. With `--ticket <TICKET>` it reads only the files named after that ticket and checks its spec, as the skills for specs do, so documents of other tickets do not stand in the way. It reads every `.md` file directly in `docs/specs/`, `docs/specs/_example/` and `docs/adr/` and the `investigation.md` of every folder in `docs/investigations/`, except `README.md` and names that start with `_`; a document of another kind kept there is reported as a problem. It checks the structure this document and the templates define: front matter keys and statuses, file names against tickets and ADR numbers, the approval fields, dates the calendar has, the numbering of requirements, tasks and sessions, that every checkbox line under "Tasks" is a task, "Check" and "Checked", and what `implemented`, an `accepted` ADR (its date) and a `ready` investigation need. Past the draft (an `approved` or `implemented` spec, an `accepted` ADR, a `ready` investigation and its roadmap) a document keeps none of its template's placeholders such as `<statement>`, outside code blocks and code spans, and none of its lines with `…` unchanged; in such a spec every task names the requirements it serves, `(R1, R2)` or a range `(R1–R3)`, each of them exists, and every requirement has a task. Front matter is one unindented `key: value` per line, each key once, the value plain text without quotes, up to an optional comment that starts with ` #`. LF and CRLF line endings are read alike. Whether a spec is sound is the reviewer's call.
