# Installing velspek: the details

The [README](README.md#install) has what an install needs. This file has the cases that come up less often.

## npx, not npm i

`npx` fetches the package into its own cache, outside the repository, and runs it. The `npm i velspek` that the npm page shows puts it into the dependencies of `package.json`, where it is not needed and gets in the way: `npx velspek` then runs the copy in `node_modules`, of the version pinned there. The kit warns when it finds itself there; `npm uninstall velspek` takes it out.

`npx` keeps a package it has fetched once and may run that copy again; `@latest` makes `update` take the newest version.

## Without a terminal

In CI, or when an agent runs the command, there is no terminal to ask in:

- A first `init` without `--tools` lists the agents, installs nothing and exits with 1: the choice is always a person's.
- Without `--memory` the memory is personal, and the run says so.

## Files you already have

| File | What happens |
|---|---|
| `AGENTS.md` | Your text stays. The kit's rules are appended as one block between `<!-- velspek:start -->` and `<!-- velspek:end -->`, followed by section 9 for the project specifics. With Codex among the agents, the run warns when the file passes 32 KiB, the part Codex reads by default. |
| `.claude/settings.json` | With Claude Code: the kit's allow and deny rules are added to yours; nothing is removed. A rule the kit added stays out on `update` once you take it out. A rule you had before the kit is not recorded as the kit's: taken out, it comes back with the next `update`, and stays out when you take it out again. A missing file is written again as a whole. |
| `.gitignore` | Missing lines are added above yours, so your own rules and exceptions keep the last word. |
| Specs, ADRs, investigations, memory records | Never touched. `init` and `update` list the ones the kit's check does not accept, such as a document of another kind under `docs/specs/`. An ADR in another format under `docs/adr/` is history: it stays as it is, the check leaves it alone and agents take no commands from it. |

## Personal and shared memory

- **personal**: two files keep the records out of git. `docs/memory/.gitignore` is committed and does so in every clone; `docs/memory/sessions/.gitignore`, next to the records, is not known to git and does so on this machine, whatever branch is checked out. A new clone or worktree does not have the records.
- **shared**: the records are committed like the other documents.

`npx velspek update --memory <mode>` changes the choice. After a change to `shared`, personal records that others already have stay closed until they run the same command themselves. After a change to `personal`, records committed before stay in git; the run says how to take them out.

Every `init` and `update` asks git how it treats the records and warns when that is not what was chosen, also when git has some of a personal memory already.

## Skill folders

Only the folders of the chosen agents are written; Codex, Cursor and OpenCode read the same folder, `.agents/skills/`, so they share one copy, and it stays while one of the three is named in `--tools`.

Every copy is the same: `SKILL.md` with `disable-model-invocation: true`, and `agents/openai.yaml`, from which Codex takes the same. Agents also read each other's folders, whichever were chosen, so each copy keeps every agent to explicit invocation. An agent that reads two of the folders lists the skill twice or takes one of the copies ([`docs/specs/_tools/README.md`](template/docs/specs/_tools/README.md), "Skills").

A skill folder that is a symbolic link to the folder of another agent, such as `.agents/skills` to `.claude/skills`, is one folder for the kit: it writes and removes each file once and leaves the link. When the folder the link names is missing, as after `uninstall` or in a fresh clone, `init` creates it.

## Update and uninstall

Both read `.velspek.json`, the record of what was installed, so commit it.

- `update` replaces the block in `AGENTS.md` and the kit's own files for the agents chosen before. A file you changed locally is kept and reported; a checkout that turns line endings into CRLF is not a local change. Section 9 is never changed. In a project from before the memory it asks once whether the memory is personal or shared.
- `uninstall` removes what was installed and leaves your documents, the memory records, section 9 and `.gitignore`, and with personal records the file that keeps them out of git on this machine. An `AGENTS.md` left with nothing but the kit's empty section 9 goes as a whole.

## A run that stops

A run that cannot finish stops before it writes: a file where the kit needs a folder, a symbolic link that leads out of the project, a damaged `.velspek.json`, a `.velspek.json` written by a newer velspek, damaged markers in `AGENTS.md`. A run interrupted while writing is completed by running the same command again.
