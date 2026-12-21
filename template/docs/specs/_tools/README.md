# Tooling

What the kit installs around the rules and the process: the skills, the way each agent reads `AGENTS.md`, the permission rules for Claude Code and the check. It is for the person who installs and maintains the kit. The rules for agents are in [AGENTS.md](../../../AGENTS.md), the process in [docs/specs/README.md](../README.md) and [docs/investigations/README.md](../../investigations/README.md).

## Skills

`npx velspek` writes the skills `vel-spec`, `vel-implement`, `vel-review` and `vel-investigate` from one source into the folder of each agent chosen at `init`; the choice is recorded under `tools` in `.velspek.json` and changed with `npx velspek update --tools <list>`. A skill changed locally is kept and reported, and no longer follows the kit.

| Agent | The kit writes to | The agent also reads | A skill is invoked as |
|---|---|---|---|
| Claude Code | `.claude/skills/` | | `/vel-spec <TICKET>` |
| Codex | `.agents/skills/` | `.github/skills/` in its experimental integration in VS Code | `$vel-spec <TICKET>`, or picked from `/skills` |
| Cursor | `.agents/skills/` | `.cursor/skills/`, `.claude/skills/`, `.codex/skills/` | `/vel-spec <TICKET>` |
| OpenCode 2.0.23 or later | `.agents/skills/` | `.opencode/skills/`, `.claude/skills/` | `@vel-spec <TICKET>` |
| GitHub Copilot in VS Code | `.github/skills/` | `.claude/skills/`, `.agents/skills/` | `/vel-spec <TICKET>` |

The documents of the kit write the Claude Code form, `/vel-spec`; read it as the form of your agent. An agent that reads two of the folders the kit wrote finds a skill twice: some list it twice, others take one copy by its name (OpenCode prefers `.agents/skills/`, and the `/` menu of VS Code shows one entry). The copies are identical, so either runs the same; a copy changed locally is not, and which one runs is up to the agent.

A skill runs only when a person invokes it. Agents read their folders whichever agents were chosen, so every copy says so in both forms: `disable-model-invocation: true` in its front matter, which Claude Code, Cursor, OpenCode 2.0.23 or later and Copilot act on, and `agents/openai.yaml` next to it, from which Codex takes the same. An older OpenCode does not, and may run a skill on its own. An agent outside this list that reads one of the folders has only the sentence in the description of the skill to go by.

## `AGENTS.md`

Codex, Cursor and OpenCode read it natively, and Copilot reads it or `.github/copilot-instructions.md`. Codex caps the combined size of `AGENTS.md` files at 32 KiB by default and leaves out the rest; with Codex among the agents, `npx velspek` warns when the `AGENTS.md` it leaves is larger. After installing the kit, open a new session and ask the agent which rule files it has loaded.

Claude Code reads `AGENTS.md` itself only when there is no `CLAUDE.md`, `.claude/CLAUDE.md` or `CLAUDE.local.md` in the working directory or above it, and not in every version and setup ([docs](https://code.claude.com/docs/en/memory#when-claude-code-reads-agents-md)). After installing the kit, open a new session and check: it prints `AGENTS.md loaded: <path>` at the start, and `/memory` lists the file. If it is not read, import it: a tracked `CLAUDE.md` next to `AGENTS.md` whose first line is `@AGENTS.md`, or the same line in an untracked `CLAUDE.local.md` for you only.

## Permissions

The kit ships permission rules for Claude Code only: shared ones in `.claude/settings.json`, personal overrides in the untracked `.claude/settings.local.json`. In the other agents AGENTS.md sections 6 and 8 hold without such a net. The deny rules cover the usual forms of force pushes, pushes to `main`, branch deletion, `reset --hard`, `commit --amend`, `rebase`, `clean`, `rm -rf` and reads of `.env` files. They match the command text ([docs](https://code.claude.com/docs/en/permissions#bash)), so they are a safety net for the commands an agent usually writes, not a protection boundary: they do not catch `git push` with no refspec while `main` is checked out, git started another way (`git -C <dir> push`, `sh -c '…'`, aliases), combined short flags such as `-uf`, or other commands with a similar effect (`git restore`, `git stash drop`, `rm -r`). Protected branches need branch protection on the remote; limits on files and network need sandboxing. For each protected branch of AGENTS.md section 9 other than `main`, add the same rules as for `main`.

## Check

`node docs/specs/_tools/check.mjs` (Node 18 or later, no dependencies) prints every problem and exits with 1, or prints `ok`; `/vel-spec`, `/vel-implement` and `/vel-investigate` run it before they report, and `/vel-implement` also before it changes anything, where a problem, or a check that cannot be run, stops it; `/vel-spec <TICKET>` puts the spec right. With `--ticket <TICKET>` it reads only the files named after that ticket and checks its spec, as the skills for specs do, so documents of other tickets do not stand in the way.

- **What it reads.** Every `.md` file directly in `docs/specs/`, `docs/specs/_example/` and `docs/adr/` and the `investigation.md` of every folder in `docs/investigations/`, except `README.md` and names that start with `_`. A document of another kind kept in `docs/specs/` is read as a spec and reported as a problem.
- **History in `docs/adr/`.** An ADR is a file that begins with a front matter with `id`, as `docs/adr/_template.md` has it. Any other document there is history, such as the ADRs a project wrote in another format before the kit: it stays as it is and is not checked, and a four-digit number at the start of its name stays taken (`docs/specs/README.md`, "ADRs").
- **Specs and ADRs.** It checks the structure `docs/specs/README.md` and the templates define: front matter keys and statuses, file names against tickets and ADR numbers, the approval fields, dates the calendar has, the numbering of requirements, tasks and sessions, that every checkbox line under "Tasks" is a task, "Check" and "Checked", and what `implemented` and an `accepted` ADR (its date) need. Past the draft (an `approved` or `implemented` spec, an `accepted` ADR, a `ready` investigation and its roadmap) a document keeps none of its template's placeholders such as `<statement>`, outside code blocks and code spans, and none of its lines with `…` unchanged; in such a spec every task names the requirements it serves, `(R1, R2)` or a range `(R1–R3)`, each of them exists, and every requirement has a task.
- **Investigations.** `investigation.md` has the template's front matter keys, an allowed status and a `slug` equal to the folder name; a `ready` investigation has a date, no `open` area in "Coverage", at least one decision (`- D<n>`) and a `roadmap.md` with at least one step (`- S<n>.`), each step with text, and neither file keeps a placeholder of its template, such as `<what is done>`, or a template line with `…` such as `- S2. ….`.
- **Front matter.** One unindented `key: value` per line, each key once, the value plain text without quotes, up to an optional comment that starts with ` #`. LF and CRLF line endings are read alike.
- **In CI.** Run it in the CI of the project too, for every pull request: `node docs/specs/_tools/check.mjs`, with Node 18 or later and nothing to install. Without `--ticket` it reads every spec, ADR and investigation, so it also finds what a run with `--ticket` leaves out: an ADR number taken twice once two branches are merged, a document damaged by a manual edit or by a merge.

The content itself is not checked: whether a spec is sound is the reviewer's call, and whether the decisions of an investigation are, the user's when setting `ready`.
