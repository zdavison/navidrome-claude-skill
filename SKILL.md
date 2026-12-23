---
name: navidrome
description: Use when the user wants to search their Navidrome music library, see what was recently added, look up an album or artist, manage Navidrome playlists, trigger a library rescan, or download tracks/albums/playlists to disk. Triggers on mentions of Navidrome, "my music library", "do I have X", "what's new in the library", "make a playlist", "rescan the library".
---

# Navidrome Music Skill

Query and manage a Navidrome music library through its Subsonic/OpenSubsonic API,
via a small Bun CLI. Navidrome is the library's source of truth: use it to check
whether music is already in the library before fetching it elsewhere.

## Prerequisites

- **Bun** installed.
- A reachable Navidrome server and a Navidrome user (username + password).

## Setup

```bash
bun install && bun run build
bun run setup.ts
```

`setup.ts` prompts for the server URL, username, password (hidden) and a
download directory, can verify the login, and writes a `.env` (permissions
`600`) that Bun auto-loads.

Environment variables: `NAVIDROME_URL`, `NAVIDROME_USER`, `NAVIDROME_PASS`,
`NAVIDROME_DOWNLOAD_DIR` (default `~/Downloads/navidrome`). They can also be
injected by a secret manager instead of `.env`, e.g.
`op run --env-file=.env.op -- bun dist/cli.js ...` with `op://` references.

The password never travels in a URL: each request uses Subsonic token auth
(`md5(password + salt)` with a fresh random salt).

## Output format (TOON)

Results print to stdout as **TOON**, a compact tab-delimited format:

- `name[N]{f1<TAB>f2<TAB>...}:` is a table header; `N` indented rows follow,
  fields TAB-separated in header order (a missing field is empty).
- A plain `key: value` line is a single scalar.

Example (`albums --sort newest --limit 2`):

```
sort: newest
albums[2]{id	name	artist	year	songs	created}:
  33eWUbeBtuF5xI030S9VEo	Wings at the Speed of Sound	Wings	1976	14	2026-11-25
  2PxN9sWm2DvD3zBdyE7MiB	London Town	Wings	1978	15	2026-11-25
```

## Commands

Run from the skill directory as `bun dist/cli.js <command>`.

| Command | What it does |
|---|---|
| `ping` | Check URL and login; prints server version. |
| `search "<q>" --type artist\|album\|track [--limit N]` | Search the library (default 10). Tracks include `format`, `bitRate` and `path`. |
| `albums [--sort newest\|recent\|frequent\|random\|starred\|alphabeticalByName] [--limit N]` | List albums. `newest` = recently added (default), `recent` = recently played. |
| `album <albumId>` | Album details plus its tracks. |
| `artist <artistId>` | An artist's albums. |
| `playlist list` | All playlists. |
| `playlist show "<name\|id>" [--limit N]` | Playlist tracks (capped at 100; a `note:` gives the true total). |
| `playlist create "<name>" --items <songId> [...]` | New playlist from song ids. |
| `playlist add "<name\|id>" --items <songId> [...]` | Append songs. |
| `scan [--full]` | Start a library scan (`--full` rescans everything). Use after new files land. |
| `scan status` | Is a scan running, and how many files are counted. |
| `download --items <songId> [...] \| --album <albumId> \| --playlist "<name\|id>" [--dir PATH]` | Download original files (no transcoding) to `NAVIDROME_DOWNLOAD_DIR` (album/playlist into a subfolder). Skips files already present at the right size; ` (2)` on name clashes; continues past failures. |

`playlist create/add`, `scan` and `download` change things; the rest are read-only.

## Typical flows

- **"Do I already have X?"** → `search "X" --type album`. If found, say so
  instead of fetching it again.
- **"What's new?"** → `albums --sort newest --limit 20`.
- **New files were added on disk** → `scan`, then `scan status` until `scanning: false`.
- **Make a mix** → `search ... --type track` for ids → `playlist create "Mix" --items ...`.

## Errors

Errors go to stderr; stdout only ever holds TOON. Exit codes: `0` ok ·
`2` missing config or bad arguments (run `bun run setup.ts`) · `3` server or
auth error (Subsonic code 40 = wrong username/password) · `1` unexpected.

## Tests

```bash
bun test
```
