import type { NavidromeClient } from "./client";

export type SearchType = "artist" | "album" | "track";

const pick = (o: Record<string, unknown>) =>
  Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));

const track = (s: any) =>
  pick({
    id: s.id,
    title: s.title,
    artist: s.artist,
    album: s.album,
    year: s.year,
    format: s.suffix,
    bitRate: s.bitRate,
    path: s.path,
  });

const album = (a: any) =>
  pick({
    id: a.id,
    name: a.name ?? a.title,
    artist: a.artist,
    year: a.year,
    songs: a.songCount,
    created: a.created?.slice(0, 10),
  });

export async function search(
  c: NavidromeClient,
  type: SearchType,
  query: string,
  limit = 10,
) {
  const r = await c.call("search3", {
    query,
    artistCount: type === "artist" ? limit : 0,
    albumCount: type === "album" ? limit : 0,
    songCount: type === "track" ? limit : 0,
  });
  const s = r.searchResult3 ?? {};
  if (type === "artist")
    return (s.artist ?? []).map((a: any) => pick({ id: a.id, name: a.name, albums: a.albumCount }));
  if (type === "album") return (s.album ?? []).map(album);
  return (s.song ?? []).map(track);
}

/** Albums by list type: newest (recently added), recent (played), random, frequent, starred. */
export async function albums(c: NavidromeClient, type: string, limit = 20) {
  const r = await c.call("getAlbumList2", { type, size: limit });
  return (r.albumList2?.album ?? []).map(album);
}

export async function getAlbum(c: NavidromeClient, id: string) {
  const r = await c.call("getAlbum", { id });
  const a = r.album;
  return { album: album(a), tracks: (a.song ?? []).map(track) };
}

export async function getArtist(c: NavidromeClient, id: string) {
  const r = await c.call("getArtist", { id });
  const a = r.artist;
  return { artist: pick({ id: a.id, name: a.name }), albums: (a.album ?? []).map(album) };
}

export async function listPlaylists(c: NavidromeClient) {
  const r = await c.call("getPlaylists");
  return (r.playlists?.playlist ?? []).map((p: any) =>
    pick({ id: p.id, name: p.name, songs: p.songCount, owner: p.owner }),
  );
}

async function findPlaylist(c: NavidromeClient, nameOrId: string) {
  const all = await listPlaylists(c);
  const p = all.find((x: any) => x.id === nameOrId || x.name === nameOrId);
  if (!p) throw new Error(`playlist not found: ${nameOrId}`);
  return p as { id: string; name: string };
}

export async function showPlaylist(c: NavidromeClient, nameOrId: string, limit = 100) {
  const p = await findPlaylist(c, nameOrId);
  const r = await c.call("getPlaylist", { id: p.id });
  const entries = r.playlist?.entry ?? [];
  const out: Record<string, unknown> = {
    name: p.name,
    songs: entries.length,
    tracks: entries.slice(0, limit).map(track),
  };
  if (entries.length > limit) out.note = `showing ${limit} of ${entries.length}; raise --limit`;
  return out;
}

/** Song ids per request. Subsonic takes ids as query params, so hundreds at once exceed URL limits (HTTP 414). */
export const BATCH = 50;

async function addInBatches(c: NavidromeClient, playlistId: string, songIds: string[]) {
  for (let i = 0; i < songIds.length; i += BATCH)
    await c.call("updatePlaylist", { playlistId, songIdToAdd: songIds.slice(i, i + BATCH) });
}

export async function createPlaylist(c: NavidromeClient, name: string, songIds: string[]) {
  const r = await c.call("createPlaylist", { name, songId: songIds.slice(0, BATCH) });
  const id = r.playlist?.id;
  if (songIds.length > BATCH) {
    if (!id) throw new Error("server did not return the new playlist id; cannot add the remaining songs");
    await addInBatches(c, id, songIds.slice(BATCH));
  }
  return { created: name, id, songs: songIds.length };
}

export async function addToPlaylist(c: NavidromeClient, nameOrId: string, songIds: string[]) {
  if (!songIds.length) throw new Error("playlist add needs at least one --items <id>");
  const p = await findPlaylist(c, nameOrId);
  await addInBatches(c, p.id, songIds);
  return { playlist: p.name, added: songIds.length };
}

export async function scanStatus(c: NavidromeClient) {
  const r = await c.call("getScanStatus");
  return pick({ ...r.scanStatus });
}

export async function startScan(c: NavidromeClient, full: boolean) {
  const r = await c.call("startScan", full ? { fullScan: true } : {});
  return pick({ started: true, full, ...r.scanStatus });
}
