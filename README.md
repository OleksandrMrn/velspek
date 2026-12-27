# velspek

[![npm](https://img.shields.io/npm/v/velspek)](https://www.npmjs.com/package/velspek)
[![test](https://github.com/OleksandrMrn/velspek/actions/workflows/test.yml/badge.svg)](https://github.com/OleksandrMrn/velspek/actions/workflows/test.yml)
[![node](https://img.shields.io/node/v/velspek)](package.json)
[![license](https://img.shields.io/npm/l/velspek)](LICENSE)

A spec-driven development kit for AI coding agents. It gives Claude Code, Codex, Cursor, OpenCode and GitHub Copilot one set of rules, four skills and approvals that live in files, so the agent stops guessing and over-building, and a decision outlives the session it was made in.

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
| Paperwork for every typo | A spec is needed only when a trigger applies: a public contract, several modules, data, a dependency, a production risk. Small changes go without documents, under the same rules. |

A rules file such as `.cursorrules` or a plain `CLAUDE.md` tells an agent how to behave. This kit adds what a rules file alone does not have: decisions recorded where the next session finds them, and points where the agent stops and a person decides.

It is Markdown and one small script: no server, no runtime dependency, no lock-in to a language or stack.

## How it works

1. `/vel-investigate <slug> <the idea in one sentence>`: for an idea with no ticket yet. Rounds of research and questions end in recorded decisions and a roadmap in `docs/investigations/<slug>/`, from which tickets are cut.
2. `/vel-spec <TICKET> [short title | what to change]`: one file, `docs/specs/<TICKET>-<slug>.md`, with what changes and why together with how: requirements with their checks, constraints, the approach on facts with file references, and the tasks split into sessions. A person approves it, in the chat, where the agent records it, or by setting `status: approved` in the file. For a large or risky draft it reminds you that the spec can be reviewed first.
3. `/vel-implement <TICKET> [S<n> | T<n>] [what to fix]`: one session per run, with scoped verification after each task, a self-review at the end and the results written into the spec. A person checks the result between sessions and says so in the chat, where the agent records it, or fills "Checked" in the spec.
4. `/vel-review [<TICKET>] [local | HEAD | <branch>] [what the change is for]`: the change against the spec, or against the project rules when there is no spec. With only the ticket of a spec that is still a draft it reviews the spec itself: contradictions, requirements without a check, missed cases, disagreement with the code and the ADRs. That review is optional, and the approval does not wait for it. It reports findings and changes nothing.

Each skill ends its report with the command for the next one, ready to copy into a new conversation: the spec leads to the implementation, the implementation to the review, the review back to the fixes or on to the next session. The review is best started in another agent, since the one that wrote the code judges it by its own assumptions.

The slash form is the one of Claude Code, Cursor and Copilot; in Codex the same skills are `$vel-spec`, `$vel-implement` and so on, in OpenCode `@vel-spec`, `@vel-implement`. A skill runs only when you invoke it, and agents never commit, push or open pull requests on their own.

A finished example is in [template/docs/specs/_example/](template/docs/specs/_example/); the rules are in [template/AGENTS.md](template/AGENTS.md), the process in [template/docs/specs/README.md](template/docs/specs/README.md).

## Install

In the root of your repository, with Node 18 or later:

```bash
npx velspek init
```

There is nothing to add to the project: `npx` fetches the package into its own cache, outside the repository, and runs it. The `npm i velspek` that the npm page shows puts it into the dependencies of `package.json`, where it is not needed and gets in the way: `npx velspek` then runs the copy in `node_modules`, of the version pinned there. The kit warns when it finds itself there; `npm uninstall velspek` takes it out.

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

`--tools claude,opencode` answers it on the command line. With no terminal to ask in, as in CI or when an agent runs the command, a first `init` without `--tools` lists the agents, installs nothing and exits with 1: the choice is always a person's.

Then:

1. Fill section 9 of `AGENTS.md`: chat language, stack, commands, the ticket key format, the integration branch and the protected branches.
2. With Claude Code: for each protected branch other than `main`, add the same deny rules as for `main` to `.claude/settings.json`.
3. Open a new agent session and check that `AGENTS.md` is loaded; `docs/specs/_tools/README.md` says how.
4. Add `node docs/specs/_tools/check.mjs` to the CI of the project. It needs Node 18 or later and nothing installed, and reads every spec, ADR and investigation, so it finds what the skills leave out, such as an ADR number taken twice after a merge.

What `init` does with files you already have:

| File | What happens |
|---|---|
| `AGENTS.md` | Your text stays. The kit's rules are appended as one block between `<!-- velspek:start -->` and `<!-- velspek:end -->`, followed by section 9 for the project specifics. With Codex among the agents, the run warns when the file passes 32 KiB, the part Codex reads by default. |
| `.claude/settings.json` | With Claude Code: the kit's allow and deny rules are added to yours; nothing is removed. A rule the kit added stays out on `update` once you take it out. A rule you had before the kit is not recorded as the kit's: taken out, it comes back with the next `update`, and stays out when you take it out again. A missing file is written again as a whole. |
| `.gitignore` | Missing lines are added above yours, so your own rules and exceptions keep the last word. |
| Specs, ADRs, investigations | Never touched. `init` lists the ones the kit's check does not accept, such as a document of another kind under `docs/specs/`. An ADR in another format under `docs/adr/` is history: it stays as it is, the check leaves it alone and agents take no commands from it. |

Later:

```bash
npx velspek@latest update
```

```bash
npx velspek uninstall
```

`npx` keeps a package it has fetched once and may run that copy again; `@latest` makes `update` take the newest version. `update` replaces the block in `AGENTS.md` and the kit's own files for the agents chosen before; a file you changed locally is kept and reported. Section 9 is never changed: it is a form for you or your agent to fill. `uninstall` removes what was installed and leaves your documents, section 9 and `.gitignore`; an `AGENTS.md` left with nothing but the kit's empty section 9 goes as a whole. Both read `.velspek.json`, the record of what was installed, so commit it.

A run that cannot finish stops before it writes: a file where the kit needs a folder, a symbolic link that leads out of the project, a damaged `.velspek.json`, a `.velspek.json` written by a newer velspek, damaged markers in `AGENTS.md`. A run interrupted while writing is completed by running the same command again. A checkout that turns line endings into CRLF is not a local change. A skill folder that is a symbolic link to the folder of another agent, such as `.agents/skills` to `.claude/skills`, is one folder for the kit: it writes and removes each file once and leaves the link. When the folder the link names is missing, as after `uninstall` or in a fresh clone, `init` creates it.

| Option | Effect |
|---|---|
| `--dry-run` | show what would change, write nothing |
| `--force` | overwrite or remove kit files that were changed locally, add back the kit's permission rules you took out, and go back from a newer version of the kit |
| `--tools <list>` | with `init` or `update`: the agents to install the skills for, of `claude`, `codex`, `cursor`, `opencode`, `copilot`, or `all`. The list is the whole choice: `update --tools claude,opencode` adds OpenCode and removes the kit's files that no agent named needs any more; `.agents/skills/` stays while one of Codex, Cursor and OpenCode is named |

## What gets installed

```
AGENTS.md                         rules for agents; section 9 is yours
.claude/settings.json             shared Claude Code permissions
.claude/skills/<skill>/           the four skills for Claude Code
.agents/skills/<skill>/           the same skills for Codex, Cursor and OpenCode
.github/skills/<skill>/           the same skills for GitHub Copilot in VS Code
docs/specs/README.md              the process: steps, sessions, statuses, review findings
docs/specs/_template/spec.md      the spec template
docs/specs/_example/              a finished fictional ticket
docs/specs/_tools/check.mjs       structural check of specs, ADRs and investigations
docs/specs/_tools/README.md       the tooling: skills per agent, loading AGENTS.md, permissions, the check
docs/adr/_template.md             architecture decision records
docs/investigations/              the investigation process and its templates
.velspek.json                     what was installed, for update and uninstall
```

Only the folders of the chosen agents are written; Codex, Cursor and OpenCode read the same folder, so they share one copy. Every copy is the same: `SKILL.md` with `disable-model-invocation: true`, and `agents/openai.yaml`, from which Codex takes the same. Agents also read each other's folders, whichever were chosen, so each copy keeps every agent to explicit invocation. An agent that reads two of the folders lists the skill twice or takes one of the copies (`docs/specs/_tools/README.md`, "Skills"). OpenCode keeps a skill to explicit invocation from version 2.0.23 on; with an older one, the kit's skills may run on their own. The kit ships permission rules for Claude Code only.

`node docs/specs/_tools/check.mjs` prints every structural problem of the specs, ADRs and investigations and exits with 1, or prints `ok`; with `--ticket <TICKET>` it checks the spec of that ticket only. The skills run it before they report, and `/vel-implement` also before it starts.

### Upgrading from 0.2.0

The skills are `vel-spec`, `vel-implement`, `vel-review` and `vel-investigate` now, so they do not meet a command built into an agent or a skill of your own: `/vel-spec` where it was `/spec`, `$vel-spec` where it was `$spec`. `npx velspek update` writes them, removes the skills under the old names unless you changed them, and brings the block up to date; it leaves section 9 as it is, and names the skills of 0.2.0 it still finds there, once, in the run that updates the kit. Section 9 of 0.2.0 has lines the kit wrote, which the block now holds; delete them by hand:

- `- Agent tooling: Claude Code skills …` names the skill folders of 0.2.0. Delete it: section 9 wins over the block, so an agent would follow it.
- `- Where architectural decisions are recorded: …` is the "Documents" line of section 0 now.
- `` - Protected branches (never pushed to, section 6; mirror them in the deny rules of `.claude/settings.json`): `` may stay, with your branches after it; the label is shorter now. So is the one of `- Integration branch`, which named `/review`.

## Developing the kit

`template/` is what gets installed; each skill has one source in `template/skills/`, from which the installer writes a copy for each agent. `bin/velspek.mjs` is the installer; its `ADAPTERS` table holds one entry per agent: the folder it reads skills from, how a skill is invoked in it and the paths that show a repository uses it. `SKILL_FILES` are the files next to `SKILL.md` in every copy, such as the policy of Codex. Supporting another agent is one more entry there and a row in "Skills" of `template/docs/specs/_tools/README.md`.

```bash
npm test
```

A rule has one home: `template/AGENTS.md` for the rules, the two READMEs under `template/docs/` for the process, the templates for the document formats. A skill applies them and a README explains them; neither redefines them.

Issues and pull requests are welcome: [CONTRIBUTING](.github/CONTRIBUTING.md). A security problem goes through the [security policy](.github/SECURITY.md), not a public issue.

## Roadmap

Next: long-term project memory for agents, in design.

## Author and license

Made by OleksandrMrn. Released under the MIT License, see [LICENSE](LICENSE).
