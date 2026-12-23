import { loadConfig, NavidromeClient, ConfigError, ApiError } from "./client";
import * as cmd from "./commands";
import { download } from "./download";
import { toon } from "./toon";

export interface ParsedArgs {
  command: string;
  positional: string[];
  flags: Record<string, string | string[] | true>;
}

const BOOLEAN_FLAGS = new Set(["full"]);

/** Parse argv. Repeated flags become arrays; boolean flags take no value. */
export function parseArgs(argv: string[]): ParsedArgs {
  const [command = "", ...rest] = argv;
  const positional: string[] = [];
  const flags: ParsedArgs["flags"] = {};
  const set = (key: string, value: string | true) => {
    const existing = flags[key];
    if (existing === undefined || value === true) flags[key] = value;
    else if (Array.isArray(existing)) existing.push(value);
    else flags[key] = [existing as string, value];
  };
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0) set(body.slice(0, eq), body.slice(eq + 1));
      else if (BOOLEAN_FLAGS.has(body)) set(body, true);
      else set(body, rest[++i] ?? "");
    } else positional.push(arg);
  }
  return { command, positional, flags };
}

const arr = (v: unknown): string[] =>
  v === undefined || v === true ? [] : Array.isArray(v) ? v : [String(v)];
const str = (v: unknown): string | undefined =>
  typeof v === "string" ? v : Array.isArray(v) ? v[v.length - 1] : undefined;
function num(v: unknown): number | undefined {
  const s = str(v);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0) throw new Error("--limit must be a positive number");
  return n;
}

const LIST_TYPES = ["newest", "recent", "frequent", "random", "starred", "alphabeticalByName"];

export const USAGE = `Usage:
  navidrome ping
  navidrome search "<query>" --type artist|album|track [--limit N]
  navidrome albums [--sort newest|recent|frequent|random|starred|alphabeticalByName] [--limit N]
  navidrome album <albumId>
  navidrome artist <artistId>
  navidrome playlist list
  navidrome playlist show "<name|id>" [--limit N]
  navidrome playlist create "<name>" --items <songId> [--items <songId> ...]
  navidrome playlist add "<name|id>" --items <songId> [--items <songId> ...]
  navidrome scan [--full]
  navidrome scan status
  navidrome download --items <songId> [...] | --album <albumId> | --playlist "<name|id>" [--dir PATH] [--limit N]`;

const out = (v: unknown) => process.stdout.write(toon(v) + "\n");

export async function run(argv: string[], env: Record<string, string | undefined>): Promise<number> {
  const { command, positional, flags } = parseArgs(argv);
  if (!command || command === "help" || command === "--help") {
    process.stderr.write(USAGE + "\n");
    return command ? 0 : 2;
  }
  try {
    const cfg = loadConfig(env);
    const c = new NavidromeClient(cfg);
    switch (command) {
      case "ping": {
        const r = await c.call("ping");
        out({ ok: true, server: r.type, serverVersion: r.serverVersion });
        return 0;
      }
      case "search": {
        const q = positional[0];
        const type = str(flags.type) as cmd.SearchType;
        if (!q) throw new UsageError("search requires a query");
        if (!["artist", "album", "track"].includes(type))
          throw new UsageError("search requires --type artist|album|track");
        out({ type, results: await cmd.search(c, type, q, num(flags.limit)) });
        return 0;
      }
      case "albums": {
        const sort = str(flags.sort) ?? "newest";
        if (!LIST_TYPES.includes(sort)) throw new UsageError(`--sort must be one of ${LIST_TYPES.join("|")}`);
        out({ sort, albums: await cmd.albums(c, sort, num(flags.limit)) });
        return 0;
      }
      case "album":
        if (!positional[0]) throw new UsageError("album requires an albumId");
        out(await cmd.getAlbum(c, positional[0]));
        return 0;
      case "artist":
        if (!positional[0]) throw new UsageError("artist requires an artistId");
        out(await cmd.getArtist(c, positional[0]));
        return 0;
      case "playlist": {
        const [sub, name] = positional;
        const items = arr(flags.items);
        if (sub === "list") out({ playlists: await cmd.listPlaylists(c) });
        else if (sub === "show" && name) out(await cmd.showPlaylist(c, name, num(flags.limit)));
        else if (sub === "create" && name) out(await cmd.createPlaylist(c, name, items));
        else if (sub === "add" && name) out(await cmd.addToPlaylist(c, name, items));
        else throw new UsageError("playlist list | show <name> | create <name> --items .. | add <name> --items ..");
        return 0;
      }
      case "scan":
        if (positional[0] === "status") out(await cmd.scanStatus(c));
        else out(await cmd.startScan(c, flags.full === true));
        return 0;
      case "download": {
        const items = arr(flags.items);
        const album = str(flags.album);
        const playlist = str(flags.playlist);
        if (!items.length && !album && !playlist)
          throw new UsageError("download requires --items, --album or --playlist");
        out(await download(c, { items, album, playlist, dir: str(flags.dir) ?? cfg.downloadDir, limit: num(flags.limit) }));
        return 0;
      }
      default:
        throw new UsageError(`unknown command: ${command}\n${USAGE}`);
    }
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}\n`);
    if (err instanceof ConfigError || err instanceof UsageError) return 2;
    if (err instanceof ApiError) return 3;
    return 1;
  }
}

class UsageError extends Error {}

if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2), process.env);
}
