# navidrome-claude-skill

A Claude Code skill for a [Navidrome](https://www.navidrome.org/) music library: search,
recently added albums, album and artist lookups, playlists (list/show/create/add),
library rescans, and downloading original files. Talks to Navidrome's Subsonic /
OpenSubsonic API with salted-token auth. Bun + TypeScript, output in TOON.

## Install

```bash
bun install && bun run build
bun run setup.ts   # server URL, username, password (hidden), download dir -> .env (600)
```

Then see [SKILL.md](SKILL.md) for commands.

## Develop

```bash
bun test
bun run build      # -> dist/cli.js
```
