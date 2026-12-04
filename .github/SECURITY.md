# Security policy

## Supported versions

Fixes go into the latest release only. Run `npx velspek@latest update` to get them.

## What counts

velspek writes files into other repositories, and a problem there is a security problem. For example:

- the installer writes, changes or removes a file outside the kit's own files, or outside the project folder;
- the permission rules in `.claude/settings.json` let an agent do what they are meant to deny;
- a skill or the rules lead an agent to run, commit or push something without the explicit request of a person.

## Reporting

Do not open a public issue. Report it privately through [GitHub's private vulnerability reporting](https://github.com/OleksandrMrn/velspek/security/advisories/new), with the velspek version, the agent, the steps and what happened.

You get an answer within a week. When the problem is confirmed, the fix is released first and the advisory is published after it, with credit to you if you want it.
