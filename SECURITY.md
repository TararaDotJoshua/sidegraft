# Security

## Reporting a problem

Please do not open a public issue. Use
[Report a vulnerability](https://github.com/TararaDotJoshua/sidegraft/security/advisories/new), which only the
maintainer can see. Fixes go into the newest version only.

## What to expect from plugins

Plugins are not sandboxed. One can do whatever T3 Code's window can, including reading your chats and giving
work to the machines you have linked. That is how Sidegraft works, not a vulnerability, so look through a
plugin's code before you add it. If someone else's plugin does harm, tell its author, and report it here too if
Sidegraft made it possible.

These would be vulnerabilities, for example:

- installing or updating a plugin writes outside `~/.sidegraft`
- a plugin that was removed or turned off still loads after a reload
- a damaged app archive or download runs code or overwrites other files
