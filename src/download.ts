import { mkdir } from "node:fs/promises";
import { statSync } from "node:fs";
import { basename, join } from "node:path";
import type { NavidromeClient } from "./client";

interface Song {
  id: string;
  title?: string;
  path?: string;
  suffix?: string;
  size?: number;
}

function fileName(s: Song): string {
  if (s.path) return basename(s.path);
  return `${(s.title ?? s.id).replace(/[\/\\:]/g, "_")}.${s.suffix ?? "bin"}`;
}

function sizeOf(p: string): number | null {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}

async function writeStream(path: string, res: Response): Promise<number> {
  if (!res.body) return Bun.write(path, res);
  const sink = Bun.file(path).writer();
  let total = 0;
  for await (const chunk of res.body as ReadableStream<Uint8Array>) {
    sink.write(chunk);
    total += chunk.byteLength;
  }
  await sink.end();
  return total;
}

/**
 * Download original files (no transcoding) for songs, an album, or a playlist.
 * Keeps original filenames, skips files already present at the right size,
 * suffixes " (2)" etc. on collisions, and carries on past single failures.
 */
export async function download(
  c: NavidromeClient,
  opts: { items?: string[]; album?: string; playlist?: string; dir: string; limit?: number },
) {
  let songs: Song[] = [];
  let dir = opts.dir;
  if (opts.album) {
    const r = await c.call("getAlbum", { id: opts.album });
    songs = r.album?.song ?? [];
    dir = join(dir, (r.album?.name ?? opts.album).replace(/[\/\\:]/g, "_"));
  } else if (opts.playlist) {
    const pls = (await c.call("getPlaylists")).playlists?.playlist ?? [];
    const p = pls.find((x: any) => x.id === opts.playlist || x.name === opts.playlist);
    if (!p) throw new Error(`playlist not found: ${opts.playlist}`);
    songs = (await c.call("getPlaylist", { id: p.id })).playlist?.entry ?? [];
    dir = join(dir, p.name.replace(/[\/\\:]/g, "_"));
  } else {
    for (const id of opts.items ?? []) songs.push((await c.call("getSong", { id })).song);
  }
  await mkdir(dir, { recursive: true });

  const results: { filename: string; status: string; error?: string }[] = [];
  const used = new Set<string>();
  for (const s of songs) {
    let name = fileName(s);
    const target0 = join(dir, name);
    if (s.size && sizeOf(target0) === s.size) {
      results.push({ filename: name, status: "skipped" });
      used.add(name);
      continue;
    }
    let n = 2;
    while (used.has(name) || sizeOf(join(dir, name)) !== null) {
      const base = fileName(s).replace(/(\.[^.]+)?$/, ` (${n++})$1`);
      name = base;
    }
    used.add(name);
    try {
      const res = await c.raw("download", { id: s.id });
      await writeStream(join(dir, name), res);
      results.push({ filename: name, status: "downloaded" });
    } catch (err) {
      results.push({
        filename: name,
        status: "failed",
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  const count = (st: string) => results.filter((r) => r.status === st).length;
  const limit = opts.limit ?? 100;
  const ordered = [
    ...results.filter((r) => r.status === "failed"),
    ...results.filter((r) => r.status !== "failed"),
  ];
  const out: Record<string, unknown> = {
    dir,
    summary: {
      total: results.length,
      downloaded: count("downloaded"),
      skipped: count("skipped"),
      failed: count("failed"),
    },
    results: ordered.slice(0, limit),
  };
  if (results.length > limit) out.note = `showing ${limit} of ${results.length}; raise --limit`;
  return out;
}
