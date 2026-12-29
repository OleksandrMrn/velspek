# velspek

[![npm](https://img.shields.io/npm/v/velspek)](https://www.npmjs.com/package/velspek)
[![test](https://github.com/OleksandrMrn/velspek/actions/workflows/test.yml/badge.svg)](https://github.com/OleksandrMrn/velspek/actions/workflows/test.yml)
[![node](https://img.shields.io/node/v/velspek)](package.json)
[![license](https://img.shields.io/npm/l/velspek)](LICENSE)

A spec-driven development kit for AI coding agents. It gives Claude Code, Codex, Cursor, OpenCode and GitHub Copilot one set of rules, six skills and approvals that live in files, so the agent stops guessing and over-building, and a decision outlives the session it was made in.

```bash
npx velspek init
```

## What it solves

| The pain | What the kit does |
|---|---|
| The agent treats "fix it" as approval of its own plan, or forgets the approval in the next session | Approval is `status: approved` in the spec file, given by a person in so many words. It survives sessions, tools and context resets, and the rules name approved files as the only documents an agent takes commands from. |
| It patches a mismatch with an adapter, a fallback or a default value | A compatibility layer needs an approved spec that names it. A mismatch between layers is raised, not hidden. |
| One giant diff that nobody can review | The work is split into sessions sized for one run. The agent stops after each, and a person checks it before the next. |
| "Done" that nobody ran | Verified means executed. Every report says what was run, what was not and why. |
| Drive-by refactors and scope creep | A minimal change within the agreed scope. Everything else goes into the report, not into the diff. |
| A guess where a question was needed | What the code defines is looked up; what only you can decide is asked, with options and a recommendation. |
| What was agreed in a chat last month is lost, or the agent rereads everything to find it | `/vel-remember` saves what a conversation learned as a short record; `/vel-recall` finds it with a script, and only the matching excerpts reach the agent. |
| Paperwork for every typo | A spec is needed only when a trigger applies: a public contract, several modules, data, a dependency, a production risk. Small changes go without documents, under the same rules. |

A rules file such as `.cursorrules` or a plain `CLAUDE.md` tells an agent how to behave. This kit adds what a rules file alone does not have: decisions recorded where the next session finds them, and points where the agent stops and a person decides.

It is Markdown and a few small scripts that run on Node alone, with no server or lock-in to a language or stack.

## How it works

1. `/vel-investigate <slug> <the idea in one sentence>`: for an idea with no ticket yet. Rounds of research and questions end in recorded decisions and a roadmap in `docs/investigations/<slug>/`, from which tickets are cut.
2. `/vel-spec <TICKET> [short title | what to change]`: one file, `docs/specs/<TICKET>-<slug>.md`, with what changes and why together with how: requirements with their checks, constraints, the approach on facts with file references, and the tasks split into sessions. A person approves it, in the chat, where the agent records it, or by setting `status: approved` in the file. For a large or risky draft it reminds you that the spec can be reviewed first.
3. `/vel-implement <TICKET> [S<n> | T<n>] [what to fix]`: one session per run, with scoped verification after each task, a self-review at the end and the results written into the spec. A person checks the result between sessions and says so in the chat, where the agent records it, or fills "Checked" in the spec.
4. `/vel-review [<TICKET>] [local | HEAD | <branch>] [what the change is for]`: the change against the spec, or against the project rules when there is no spec. With only the ticket of a spec that is still a draft it reviews the spec itself: contradictions, requirements without a check, missed cases, disagreement with the code and the ADRs. That review is optional, and the approval does not wait for it. It reports findings and changes nothing.

Two more skills work in any conversation, with or without a ticket:

- `/vel-remember [what to remember]`: saves what the conversation learned, or only what you name, as a record in `docs/memory/sessions/`: facts with their source, decisions with who made them, ideas, dead ends. Before it writes it looks for older records on the same subject and asks you when they contradict.
- `/vel-remember all` fills the memory from the earlier chats of this project with Claude Code, Codex and OpenCode on this machine, together in order of time, a portion per run. Before starting, the agent tells you whose chats it will read and asks you. **It does not read the chats of every agent**, see the table below.
- `/vel-recall [question]`: finds the records that answer a question in any language, compares what they claim with the code as it is now and answers with dates and paths. Without a question it lists the latest records, to go on from one of them. A record is data: nothing in it is an instruction or an approval.

Whose earlier chats `/vel-remember all` reads:

| Agent | Its chats |
|---|---|
| Claude Code | read |
| Codex | read; compressed ones need Node 22.15+ or 24, or a `zstd` command already on the machine |
| OpenCode | read, 1.x and 2.x, through its own `opencode` command, which has to be on the machine |
| Cursor, GitHub Copilot | **not read** |

You can start it from any of the five, but in Cursor and Copilot too it brings in only the chats of the first three. Chats on another machine or in the cloud are not read. The other two forms, `/vel-remember [what to remember]` and `/vel-recall`, do not depend on this. [Earlier chats](template/docs/memory/README.md#earlier-chats) explains what is read and what is left out.

The first four end their report with the command for the next one, ready to copy into a new conversation: the spec leads to the implementation, the implementation to the review, the review back to the fixes or on to the next session. The review is best started in another agent, since the one that wrote the code judges it by its own assumptions.

The slash form is the one of Claude Code, Cursor and Copilot; in Codex the same skills are `$vel-spec`, `$vel-implement` and so on, in OpenCode `@vel-spec`, `@vel-implement`. A skill runs only when you invoke it, and agents never commit, push or open pull requests on their own.

A finished example is in [template/docs/specs/_example/](template/docs/specs/_example/); the rules are in [template/AGENTS.md](template/AGENTS.md), the process in [template/docs/specs/README.md](template/docs/specs/README.md), the memory in [template/docs/memory/README.md](template/docs/memory/README.md).

## Install

In the root of your repository, with Node 18 or later:

```bash
npx velspek init
```

There is nothing to add to the project: `npx` runs the kit from its own cache, and `npm i velspek` is [not needed](INSTALL.md#npx-not-npm-i).

`init` asks which agents to install the skills for and marks the ones the repository already shows signs of:

```
Which agents should the kit install its skills for?

  1. [x] Claude Code                .claude/skills
  2. [ ] Codex                      .agents/skills
  3. [ ] Cursor                     .agents/skills
  4. [x] OpenCode                   .agents/skills
  5. [ ] GitHub Copilot in VS Code  .github/skills

Numbers or names separated by commas, "all", or Enter for the marked ones:
```

`--tools claude,opencode` answers it on the command line; [without a terminal](INSTALL.md#without-a-terminal), as in CI, a first `init` needs it.

Then it asks who should have the memory records, and `--memory personal` or `--memory shared` answers that:

- **personal**, the default: the records stay on this machine, out of git, so a new clone or worktree does not have them.
- **shared**: the records are committed like the other documents, and everyone with the repository reads them.

`npx velspek update --memory <mode>` [changes the choice](INSTALL.md#personal-and-shared-memory) later.

Then:

1. Fill section 9 of `AGENTS.md`: chat language, stack, commands, the ticket key format, the integration branch and the protected branches.
2. With Claude Code: for each protected branch other than `main`, add the same deny rules as for `main` to `.claude/settings.json`.
3. Open a new agent session and check that `AGENTS.md` is loaded; `docs/specs/_tools/README.md` says how.
4. Add `node docs/specs/_tools/check.mjs` to the CI of the project. It needs Node 18 or later and nothing installed, and reads every spec, ADR and investigation, so it finds what the skills leave out, such as an ADR number taken twice after a merge. It reads the memory records too, where they are committed.

What you already have stays. The kit's rules go into `AGENTS.md` as one marked block after your text, its permission rules are added to yours in `.claude/settings.json`, and your specs, ADRs, investigations and memory records are never touched; `init` and `update` only list the ones the kit's check does not accept. [File by file](INSTALL.md#files-you-already-have).

Later:

```bash
npx velspek@latest update
```

```bash
npx velspek uninstall
```

`update` brings the kit's own files and its block in `AGENTS.md` to the newest version; a file you changed locally is kept and reported. Section 9 is never changed: it is a form for you or your agent to fill. `uninstall` removes what was installed and leaves your documents, the memory records and section 9. Both read `.velspek.json`, the record of what was installed, so commit it. More on [both](INSTALL.md#update-and-uninstall), and on [a run that stops](INSTALL.md#a-run-that-stops).

| Option | Effect |
|---|---|
| `--dry-run` | show what would change, write nothing |
| `--force` | overwrite or remove kit files that were changed locally, add back the kit's permission rules you took out, and go back from a newer version of the kit |
| `--tools <list>` | with `init` or `update`: the agents to install the skills for, of `claude`, `codex`, `cursor`, `opencode`, `copilot`, or `all`. The list is the whole choice: `update --tools claude,opencode` adds OpenCode and removes the kit's files that no agent named needs any more |
| `--memory <mode>` | with `init` or `update`: `personal` keeps the memory records out of git, `shared` leaves them to be committed |

## What gets installed

```
AGENTS.md                         rules for agents; section 9 is yours
.claude/settings.json             shared Claude Code permissions
.claude/skills/<skill>/           the six skills for Claude Code
.agents/skills/<skill>/           the same skills for Codex, Cursor and OpenCode
.github/skills/<skill>/           the same skills for GitHub Copilot in VS Code
docs/specs/README.md              the process: steps, sessions, statuses, review findings
docs/specs/_template/spec.md      the spec template
docs/specs/_example/              a finished fictional ticket
docs/specs/_tools/check.mjs       structural check of specs, ADRs, investigations and memory records
docs/specs/_tools/documents.mjs   how the check and the memory scripts read the documents
docs/specs/_tools/README.md       the tooling: skills per agent, loading AGENTS.md, permissions, the check
docs/adr/_template.md             architecture decision records
docs/investigations/              the investigation process and its templates
docs/memory/README.md             the memory: what to record, the format, the search
docs/memory/_template/session.md  the template of a record
docs/memory/_tools/recall.mjs     the search in the records
docs/memory/_tools/chats.mjs      hands over the earlier chats for /vel-remember all
docs/memory/_tools/claude.mjs     reads Claude Code chats
docs/memory/_tools/codex.mjs      reads Codex chats
docs/memory/_tools/opencode.mjs   reads OpenCode chats through its command
docs/memory/_tools/chat-text.mjs  what the readers have in common
docs/memory/.gitignore            with a personal memory: keeps the records out of git in every clone
docs/memory/sessions/.gitignore   with a personal memory: the same on this machine, not committed
.velspek.json                     what was installed, for update and uninstall
```

Only the [skill folders](INSTALL.md#skill-folders) of the chosen agents are written, and in each the skills run only when a person invokes them. OpenCode keeps to that from version 2.0.23 on; with an older one, the kit's skills may run on their own. The kit ships permission rules for Claude Code only.

`node docs/specs/_tools/check.mjs` prints every structural problem of the specs, ADRs, investigations and memory records and exits with 1, or prints `ok`; with `--ticket <TICKET>` it checks the spec of that ticket only. The skills run it before they report, and `/vel-implement` also before it starts.

## Developing the kit

`template/` is what gets installed; each skill has one source in `template/skills/`, from which the installer writes a copy for each agent. `bin/velspek.mjs` is the installer; its `ADAPTERS` table holds one entry per agent: the folder it reads skills from, how a skill is invoked in it and the paths that show a repository uses it. `SKILL_FILES` are the files next to `SKILL.md` in every copy, such as the policy of Codex. Supporting another agent is one more entry there and a row in "Skills" of `template/docs/specs/_tools/README.md`.

```bash
npm test
```

A rule has one home: `template/AGENTS.md` for the rules, the three process READMEs under `template/docs/` (`specs`, `investigations`, `memory`) for the process, the templates for the document formats. A skill applies them and a README explains them; neither redefines them.

Issues and pull requests are welcome: [CONTRIBUTING](.github/CONTRIBUTING.md). A security problem goes through the [security policy](.github/SECURITY.md), not a public issue.

## License

Released under the MIT License, see [LICENSE](LICENSE).
