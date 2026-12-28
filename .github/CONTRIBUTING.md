# Contributing to velspek

Issues and pull requests are welcome. velspek is small on purpose. The kit consists of Markdown, one installer and a few small scripts with no runtime dependency. A change keeps it that way.

## Before you start

- **A bug:** open an issue with the bug report form.
- **A new agent, or a change to the rules or the process:** open an issue first, so the change is agreed before it is written.
- **A security problem:** not in a public issue; see [SECURITY.md](SECURITY.md).

## Setup

Node 18 or later. There is nothing to install.

```bash
npm test
```

To try the installer on a project of your own:

```bash
node bin/velspek.mjs init <folder> --tools <agents> --dry-run
```

## Where things live

The layout of the repository and the rule that each rule has one home are in the README, ["Developing the kit"](../README.md#developing-the-kit). A change to a rule includes the places that apply or explain it: the templates, the example, the check script and its tests.

## Adding an agent

1. One entry in `ADAPTERS` in `bin/velspek.mjs`: its label, the folder it reads skills from, how a skill is invoked in it and the paths that show a repository uses it.
2. A row in "Skills" of `template/docs/specs/_tools/README.md`, and the agent in `README.md` and `INSTALL.md` wherever the agents are listed.
3. Tests in `test/cli.test.mjs` for `init`, `update` and `uninstall` with the agent.
4. In the pull request: the version of the agent you ran it in, and what it did with the skills: they are listed, each `vel-*` name reaches the kit's skill, and the agent does not run a skill on its own.

## Pull requests

- One change per pull request. `npm test` passes on CI, on Linux and Windows.
- A change in behaviour updates `README.md`, `INSTALL.md` for the details of the installer, and the docs under `template/` in the same pull request.
- Commit messages are one short lowercase line in the imperative, such as `fix installer and check: CRLF checkouts`, with details below it when needed.

By contributing you agree that your contribution is released under the [MIT License](../LICENSE).
