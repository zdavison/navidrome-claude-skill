// @bun
// src/client.ts
import { createHash, randomBytes } from "crypto";
function loadConfig(env) {
  const baseUrl = (env.NAVIDROME_URL ?? "").trim().replace(/\/+$/, "");
  const user = (env.NAVIDROME_USER ?? "").trim();
  const pass = env.NAVIDROME_PASS ?? "";
  const missing = [
    !baseUrl && "NAVIDROME_URL",
    !user && "NAVIDROME_USER",
    !pass && "NAVIDROME_PASS"
  ].filter(Boolean);
  if (missing.length)
    throw new ConfigError(`Missing ${missing.join(", ")}. Run \`bun run setup.ts\` in the skill directory.`);
  const home = env.HOME ?? ".";
  const downloadDir = env.NAVIDROME_DOWNLOAD_DIR?.trim() || `${home}/Downloads/navidrome`;
  return { baseUrl, user, pass, downloadDir };
}

class ConfigError extends Error {
}

class ApiError extends Error {
  code;
  constructor(message, code) {
    super(message);
    this.code = code;
  }
}

class NavidromeClient {
  cfg;
  fetchFn;
  constructor(cfg, fetchFn = fetch) {
    this.cfg = cfg;
    this.fetchFn = fetchFn;
  }
  url(endpoint, params = {}) {
    const salt = randomBytes(8).toString("hex");
    const token = createHash("md5").update(this.cfg.pass + salt).digest("hex");
    const q = new URLSearchParams({
      u: this.cfg.user,
      t: token,
      s: salt,
      v: "1.16.1",
      c: "pirate-navidrome-skill",
      f: "json"
    });
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined)
        continue;
      if (Array.isArray(v))
        for (const item of v)
          q.append(k, String(item));
      else
        q.append(k, String(v));
    }
    return `${this.cfg.baseUrl}/rest/${endpoint}.view?${q}`;
  }
  async call(endpoint, params = {}) {
    const res = await this.fetchFn(this.url(endpoint, params));
    if (!res.ok)
      throw new ApiError(`HTTP ${res.status} from ${endpoint}`);
    const body = await res.json();
    const r = body?.["subsonic-response"];
    if (!r)
      throw new ApiError(`Unexpected response from ${endpoint}`);
    if (r.status !== "ok")
      throw new ApiError(`${endpoint}: ${r.error?.message ?? "failed"}`, r.error?.code);
    return r;
  }
  async raw(endpoint, params = {}) {
    const res = await this.fetchFn(this.url(endpoint, params));
    if (!res.ok)
      throw new ApiError(`HTTP ${res.status} from ${endpoint}`);
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("json") || type.includes("xml")) {
      const text = await res.text();
      throw new ApiError(`${endpoint}: ${text.slice(0, 200)}`);
    }
    return res;
  }
}

// src/commands.ts
var pick = (o) => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== ""));
var track = (s) => pick({
  id: s.id,
  title: s.title,
  artist: s.artist,
  album: s.album,
  year: s.year,
  format: s.suffix,
  bitRate: s.bitRate,
  path: s.path
});
var album = (a) => pick({
  id: a.id,
  name: a.name ?? a.title,
  artist: a.artist,
  year: a.year,
  songs: a.songCount,
  created: a.created?.slice(0, 10)
});
async function search(c, type, query, limit = 10) {
  const r = await c.call("search3", {
    query,
    artistCount: type === "artist" ? limit : 0,
    albumCount: type === "album" ? limit : 0,
    songCount: type === "track" ? limit : 0
  });
  const s = r.searchResult3 ?? {};
  if (type === "artist")
    return (s.artist ?? []).map((a) => pick({ id: a.id, name: a.name, albums: a.albumCount }));
  if (type === "album")
    return (s.album ?? []).map(album);
  return (s.song ?? []).map(track);
}
async function albums(c, type, limit = 20) {
  const r = await c.call("getAlbumList2", { type, size: limit });
  return (r.albumList2?.album ?? []).map(album);
}
async function getAlbum(c, id) {
  const r = await c.call("getAlbum", { id });
  const a = r.album;
  return { album: album(a), tracks: (a.song ?? []).map(track) };
}
async function getArtist(c, id) {
  const r = await c.call("getArtist", { id });
  const a = r.artist;
  return { artist: pick({ id: a.id, name: a.name }), albums: (a.album ?? []).map(album) };
}
async function listPlaylists(c) {
  const r = await c.call("getPlaylists");
  return (r.playlists?.playlist ?? []).map((p) => pick({ id: p.id, name: p.name, songs: p.songCount, owner: p.owner }));
}
async function findPlaylist(c, nameOrId) {
  const all = await listPlaylists(c);
  const p = all.find((x) => x.id === nameOrId || x.name === nameOrId);
  if (!p)
    throw new Error(`playlist not found: ${nameOrId}`);
  return p;
}
async function showPlaylist(c, nameOrId, limit = 100) {
  const p = await findPlaylist(c, nameOrId);
  const r = await c.call("getPlaylist", { id: p.id });
  const entries = r.playlist?.entry ?? [];
  const out = {
    name: p.name,
    songs: entries.length,
    tracks: entries.slice(0, limit).map(track)
  };
  if (entries.length > limit)
    out.note = `showing ${limit} of ${entries.length}; raise --limit`;
  return out;
}
var BATCH = 50;
async function addInBatches(c, playlistId, songIds) {
  for (let i = 0;i < songIds.length; i += BATCH)
    await c.call("updatePlaylist", { playlistId, songIdToAdd: songIds.slice(i, i + BATCH) });
}
async function createPlaylist(c, name, songIds) {
  const r = await c.call("createPlaylist", { name, songId: songIds.slice(0, BATCH) });
  const id = r.playlist?.id;
  if (songIds.length > BATCH) {
    if (!id)
      throw new Error("server did not return the new playlist id; cannot add the remaining songs");
    await addInBatches(c, id, songIds.slice(BATCH));
  }
  return { created: name, id, songs: songIds.length };
}
async function addToPlaylist(c, nameOrId, songIds) {
  if (!songIds.length)
    throw new Error("playlist add needs at least one --items <id>");
  const p = await findPlaylist(c, nameOrId);
  await addInBatches(c, p.id, songIds);
  return { playlist: p.name, added: songIds.length };
}
async function scanStatus(c) {
  const r = await c.call("getScanStatus");
  return pick({ ...r.scanStatus });
}
async function startScan(c, full) {
  const r = await c.call("startScan", full ? { fullScan: true } : {});
  return pick({ started: true, full, ...r.scanStatus });
}

// src/download.ts
import { mkdir } from "fs/promises";
import { statSync } from "fs";
import { basename, join } from "path";
function fileName(s) {
  if (s.path)
    return basename(s.path);
  return `${(s.title ?? s.id).replace(/[\/\\:]/g, "_")}.${s.suffix ?? "bin"}`;
}
function sizeOf(p) {
  try {
    return statSync(p).size;
  } catch {
    return null;
  }
}
async function writeStream(path, res) {
  if (!res.body)
    return Bun.write(path, res);
  const sink = Bun.file(path).writer();
  let total = 0;
  for await (const chunk of res.body) {
    sink.write(chunk);
    total += chunk.byteLength;
  }
  await sink.end();
  return total;
}
async function download(c, opts) {
  let songs = [];
  let dir = opts.dir;
  if (opts.album) {
    const r = await c.call("getAlbum", { id: opts.album });
    songs = r.album?.song ?? [];
    dir = join(dir, (r.album?.name ?? opts.album).replace(/[\/\\:]/g, "_"));
  } else if (opts.playlist) {
    const pls = (await c.call("getPlaylists")).playlists?.playlist ?? [];
    const p = pls.find((x) => x.id === opts.playlist || x.name === opts.playlist);
    if (!p)
      throw new Error(`playlist not found: ${opts.playlist}`);
    songs = (await c.call("getPlaylist", { id: p.id })).playlist?.entry ?? [];
    dir = join(dir, p.name.replace(/[\/\\:]/g, "_"));
  } else {
    for (const id of opts.items ?? [])
      songs.push((await c.call("getSong", { id })).song);
  }
  await mkdir(dir, { recursive: true });
  const results = [];
  const used = new Set;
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
        error: err instanceof Error ? err.message : String(err)
      });
    }
  }
  const count = (st) => results.filter((r) => r.status === st).length;
  const limit = opts.limit ?? 100;
  const ordered = [
    ...results.filter((r) => r.status === "failed"),
    ...results.filter((r) => r.status !== "failed")
  ];
  const out = {
    dir,
    summary: {
      total: results.length,
      downloaded: count("downloaded"),
      skipped: count("skipped"),
      failed: count("failed")
    },
    results: ordered.slice(0, limit)
  };
  if (results.length > limit)
    out.note = `showing ${limit} of ${results.length}; raise --limit`;
  return out;
}

// node_modules/@toon-format/toon/dist/index.mjs
var NULL_LITERAL = "null";
var DELIMITERS = {
  comma: ",",
  tab: "\t",
  pipe: "|"
};
var DEFAULT_DELIMITER = DELIMITERS.comma;
function escapeString(value) {
  return value.replace(/\\/g, `\\\\`).replace(/"/g, `\\"`).replace(/\n/g, `\\n`).replace(/\r/g, `\\r`).replace(/\t/g, `\\t`).replace(/[\u0000-\u001F]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
}
function isBooleanOrNullLiteral(token) {
  return token === "true" || token === "false" || token === "null";
}
function setOwnProperty(target, key, value) {
  if (key === "__proto__") {
    Object.defineProperty(target, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true
    });
    return;
  }
  target[key] = value;
}
var COMMENT_LINE_PATTERN = new RegExp(`(?:^\uFEFF?|\\n) *#`);
var RawString = class {
  constructor(value) {
    if (COMMENT_LINE_PATTERN.test(value))
      throw new TypeError(`Raw string must not contain a line starting with "#": ${JSON.stringify(value)}`);
    this.value = value;
  }
};
function isRawString(value) {
  return value instanceof RawString;
}
var SURROGATE_PATTERN = /[\uD800-\uDFFF]/;
function normalizeValue(value) {
  if (value === null)
    return null;
  if (isRawString(value))
    return value;
  if (typeof value === "object" && value !== null && "toJSON" in value && typeof value.toJSON === "function") {
    const next = value.toJSON();
    if (next !== value)
      return normalizeValue(next);
  }
  if (typeof value === "string") {
    assertNoLoneSurrogate(value, "string value");
    return value;
  }
  if (typeof value === "boolean")
    return value;
  if (typeof value === "number") {
    if (Object.is(value, -0))
      return 0;
    if (!Number.isFinite(value))
      return null;
    return value;
  }
  if (typeof value === "bigint") {
    if (value >= Number.MIN_SAFE_INTEGER && value <= Number.MAX_SAFE_INTEGER)
      return Number(value);
    return value.toString();
  }
  if (value instanceof Date)
    return value.toISOString();
  if (Array.isArray(value))
    return Array.from(value, normalizeValue);
  if (value instanceof Set)
    return Array.from(value).map(normalizeValue);
  if (value instanceof Map)
    return Object.fromEntries(Array.from(value, ([k, v]) => [String(k), normalizeValue(v)]));
  if (isPlainObject(value)) {
    const encodedValues = {};
    for (const key in value)
      if (Object.hasOwn(value, key)) {
        assertNoLoneSurrogate(key, "object key");
        setOwnProperty(encodedValues, key, normalizeValue(value[key]));
      }
    return encodedValues;
  }
  return null;
}
function assertNoLoneSurrogate(value, context) {
  if (!SURROGATE_PATTERN.test(value))
    return;
  for (let index = 0;index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code < 55296 || code > 57343)
      continue;
    const isHighSurrogate = code <= 56319;
    const next = value.charCodeAt(index + 1);
    if (isHighSurrogate && next >= 56320 && next <= 57343) {
      index++;
      continue;
    }
    throw new TypeError(`Cannot encode ${context} containing an unpaired surrogate U+${code.toString(16).toUpperCase()} at index ${index}`);
  }
}
function isJsonPrimitive(value) {
  return value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean";
}
function isEncodablePrimitive(value) {
  return isJsonPrimitive(value) || isRawString(value);
}
function isJsonArray(value) {
  return Array.isArray(value);
}
function isJsonObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) && !isRawString(value);
}
function isEmptyObject(value) {
  return Object.keys(value).length === 0;
}
function isPlainObject(value) {
  if (value === null || typeof value !== "object")
    return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}
function isArrayOfPrimitives(value) {
  return value.length === 0 || value.every((item) => isEncodablePrimitive(item));
}
function isArrayOfArrays(value) {
  return value.length === 0 || value.every((item) => isJsonArray(item));
}
function isArrayOfObjects(value) {
  return value.length === 0 || value.every((item) => isJsonObject(item));
}
var NUMERIC_LIKE_PATTERN = /^[+-]?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/i;
function assertValidDelimiter(delimiter) {
  if (!Object.values(DELIMITERS).includes(delimiter))
    throw new TypeError(`Invalid delimiter ${JSON.stringify(delimiter)}. Valid delimiters are: comma (,), tab (\\t), pipe (|)`);
}
function isValidUnquotedKey(key) {
  return /^[A-Z_][\w.]*$/i.test(key);
}
function isSafeUnquoted(value, delimiter = DEFAULT_DELIMITER) {
  if (!value)
    return false;
  if (/^[ \t]|[ \t]$/.test(value))
    return false;
  if (isBooleanOrNullLiteral(value) || isNumericLike(value))
    return false;
  if (value.includes(":"))
    return false;
  if (value.includes('"') || value.includes("\\"))
    return false;
  if (/[[\]{}]/.test(value))
    return false;
  if (/[\u0000-\u001F]/.test(value))
    return false;
  if (value.includes(delimiter))
    return false;
  if (value.startsWith("-"))
    return false;
  if (value.startsWith("#"))
    return false;
  return true;
}
function isNumericLike(value) {
  return NUMERIC_LIKE_PATTERN.test(value);
}
function encodePrimitive(value, delimiter) {
  if (isRawString(value))
    return value.value;
  if (value === null)
    return NULL_LITERAL;
  if (typeof value === "boolean")
    return String(value);
  if (typeof value === "number")
    return String(value);
  return encodeStringLiteral(value, delimiter);
}
function encodeStringLiteral(value, delimiter = DEFAULT_DELIMITER) {
  if (isSafeUnquoted(value, delimiter))
    return value;
  return `"${escapeString(value)}"`;
}
function encodeKey(key) {
  if (isValidUnquotedKey(key))
    return key;
  return `"${escapeString(key)}"`;
}
function encodeAndJoinPrimitives(values, delimiter = DEFAULT_DELIMITER) {
  return values.map((v) => encodePrimitive(v, delimiter)).join(delimiter);
}
function formatHeader(length, options) {
  const key = options?.key;
  const fields = options?.fields;
  const delimiter = options?.delimiter ?? ",";
  let header = "";
  if (key != null)
    header += encodeKey(key);
  header += `[${length}${options?.keyed ? ":" : ""}${delimiter !== DEFAULT_DELIMITER ? delimiter : ""}]`;
  if (fields)
    header += `{${formatFieldSegment(fields, delimiter)}}`;
  header += ":";
  return header;
}
function formatFieldSegment(fields, delimiter) {
  return fields.map((field) => encodeKey(field.name) + (field.children ? `{${formatFieldSegment(field.children, delimiter)}}` : "")).join(delimiter);
}
function extractTabularFields(rows) {
  if (rows.length === 0)
    return;
  const firstKeys = Object.keys(rows[0]);
  if (firstKeys.length === 0)
    return;
  for (const row of rows) {
    if (Object.keys(row).length !== firstKeys.length)
      return;
    for (const key of firstKeys)
      if (!Object.hasOwn(row, key))
        return;
  }
  const fieldNodes = [];
  for (const key of firstKeys) {
    const fieldNode = classifyColumn(key, rows.map((row) => row[key]));
    if (!fieldNode)
      return;
    fieldNodes.push(fieldNode);
  }
  return fieldNodes;
}
function extractKeyedTabularFields(value) {
  const entryValues = Object.values(value);
  if (entryValues.length < 2)
    return;
  if (!entryValues.every((entryValue) => isJsonObject(entryValue) && !isEmptyObject(entryValue)))
    return;
  return extractTabularFields(entryValues);
}
function collectRowLeaves(row, fields) {
  const leaves = [];
  collectLeafValues(row, fields, leaves);
  return leaves;
}
function classifyColumn(name, values) {
  if (values.every((value) => isEncodablePrimitive(value)))
    return { name };
  if (!values.every((value) => isJsonObject(value) && !isEmptyObject(value)))
    return;
  const children = extractTabularFields(values);
  if (!children)
    return;
  return {
    name,
    children
  };
}
function collectLeafValues(row, fields, leaves) {
  for (const field of fields) {
    const value = row[field.name];
    if (field.children)
      collectLeafValues(value, field.children, leaves);
    else
      leaves.push(value);
  }
}
function* encodeJsonValue(value, options, depth) {
  if (isEncodablePrimitive(value)) {
    const encodedPrimitive = typeof value === "string" && value.startsWith("\uFEFF") ? `"${escapeString(value)}"` : encodePrimitive(value, options.delimiter);
    if (encodedPrimitive !== "")
      yield encodedPrimitive;
    return;
  }
  if (isJsonArray(value))
    yield* encodeArrayLines(undefined, value, depth, options);
  else if (isJsonObject(value)) {
    const keyedFields = extractKeyedTabularFields(value);
    if (keyedFields) {
      yield* encodeKeyedObjectLines(undefined, value, keyedFields, depth, options);
      return;
    }
    yield* encodeObjectLines(value, depth, options);
  }
}
function* encodeObjectLines(value, depth, options) {
  for (const [key, val] of Object.entries(value))
    yield* encodeKeyValuePairLines(key, val, depth, options);
}
function* encodeKeyValuePairLines(key, value, depth, options) {
  const encodedKey = encodeKey(key);
  if (isEncodablePrimitive(value))
    yield indentedLine(depth, `${encodedKey}: ${encodePrimitive(value, options.delimiter)}`, options.indentSize);
  else if (isJsonArray(value))
    yield* encodeArrayLines(key, value, depth, options);
  else if (isJsonObject(value)) {
    const keyedFields = extractKeyedTabularFields(value);
    if (keyedFields) {
      yield* encodeKeyedObjectLines(key, value, keyedFields, depth, options);
      return;
    }
    yield indentedLine(depth, `${encodedKey}:`, options.indentSize);
    if (!isEmptyObject(value))
      yield* encodeObjectLines(value, depth + 1, options);
  }
}
function* encodeKeyedObjectLines(key, value, fields, depth, options) {
  const entries = Object.entries(value);
  yield indentedLine(depth, formatHeader(entries.length, {
    key,
    fields,
    delimiter: options.delimiter,
    keyed: true
  }), options.indentSize);
  yield* encodeKeyedEntryRowsLines(entries, fields, depth + 1, options);
}
function* encodeKeyedEntryRowsLines(entries, fields, depth, options) {
  for (const [entryKey, entryValue] of entries) {
    const leaves = collectRowLeaves(entryValue, fields);
    yield indentedLine(depth, `${encodeKey(entryKey)}: ${encodeAndJoinPrimitives(leaves, options.delimiter)}`, options.indentSize);
  }
}
function* encodeArrayLines(key, value, depth, options) {
  if (value.length === 0) {
    yield indentedLine(depth, key != null ? `${encodeKey(key)}: []` : "[]", options.indentSize);
    return;
  }
  if (isArrayOfPrimitives(value)) {
    yield indentedLine(depth, encodeInlineArrayLine(value, options.delimiter, key), options.indentSize);
    return;
  }
  if (isArrayOfArrays(value)) {
    if (value.every((arr) => isArrayOfPrimitives(arr))) {
      yield* encodeArrayOfArraysAsListItemsLines(key, value, depth, options);
      return;
    }
  }
  if (isArrayOfObjects(value)) {
    const fields = extractTabularFields(value);
    if (fields)
      yield* encodeArrayOfObjectsAsTabularLines(key, value, fields, depth, options);
    else
      yield* encodeMixedArrayAsListItemsLines(key, value, depth, options);
    return;
  }
  yield* encodeMixedArrayAsListItemsLines(key, value, depth, options);
}
function* encodeArrayOfArraysAsListItemsLines(prefix, values, depth, options) {
  yield indentedLine(depth, formatHeader(values.length, {
    key: prefix,
    delimiter: options.delimiter
  }), options.indentSize);
  for (const arr of values)
    if (isArrayOfPrimitives(arr)) {
      const arrayLine = encodeInlineArrayLine(arr, options.delimiter);
      yield indentedListItem(depth + 1, arrayLine, options.indentSize);
    }
}
function encodeInlineArrayLine(values, delimiter, prefix) {
  const header = formatHeader(values.length, {
    key: prefix,
    delimiter
  });
  const joinedValue = encodeAndJoinPrimitives(values, delimiter);
  if (values.length === 0)
    return header;
  return `${header} ${joinedValue}`;
}
function* encodeArrayOfObjectsAsTabularLines(prefix, rows, fields, depth, options) {
  yield indentedLine(depth, formatHeader(rows.length, {
    key: prefix,
    fields,
    delimiter: options.delimiter
  }), options.indentSize);
  yield* writeTabularRowsLines(rows, fields, depth + 1, options);
}
function* writeTabularRowsLines(rows, fields, depth, options) {
  for (const row of rows)
    yield indentedLine(depth, encodeAndJoinPrimitives(collectRowLeaves(row, fields), options.delimiter), options.indentSize);
}
function* encodeMixedArrayAsListItemsLines(prefix, items, depth, options) {
  yield indentedLine(depth, formatHeader(items.length, {
    key: prefix,
    delimiter: options.delimiter
  }), options.indentSize);
  for (const item of items)
    yield* encodeListItemValueLines(item, depth + 1, options);
}
function* encodeObjectAsListItemLines(obj, depth, options) {
  if (isEmptyObject(obj)) {
    yield indentedLine(depth, "-", options.indentSize);
    return;
  }
  const entries = Object.entries(obj);
  const [firstKey, firstValue] = entries[0];
  const restEntries = entries.slice(1);
  if (isJsonArray(firstValue) && isArrayOfObjects(firstValue)) {
    const fields = extractTabularFields(firstValue);
    if (fields) {
      yield indentedListItem(depth, formatHeader(firstValue.length, {
        key: firstKey,
        fields,
        delimiter: options.delimiter
      }), options.indentSize);
      yield* writeTabularRowsLines(firstValue, fields, depth + 2, options);
      if (restEntries.length > 0)
        yield* encodeObjectLines(Object.fromEntries(restEntries), depth + 1, options);
      return;
    }
  }
  if (isJsonObject(firstValue)) {
    const keyedFields = extractKeyedTabularFields(firstValue);
    if (keyedFields) {
      const keyedEntries = Object.entries(firstValue);
      yield indentedListItem(depth, formatHeader(keyedEntries.length, {
        key: firstKey,
        fields: keyedFields,
        delimiter: options.delimiter,
        keyed: true
      }), options.indentSize);
      yield* encodeKeyedEntryRowsLines(keyedEntries, keyedFields, depth + 2, options);
      if (restEntries.length > 0)
        yield* encodeObjectLines(Object.fromEntries(restEntries), depth + 1, options);
      return;
    }
  }
  const encodedKey = encodeKey(firstKey);
  if (isEncodablePrimitive(firstValue))
    yield indentedListItem(depth, `${encodedKey}: ${encodePrimitive(firstValue, options.delimiter)}`, options.indentSize);
  else if (isJsonArray(firstValue)) {
    if (firstValue.length === 0)
      yield indentedListItem(depth, `${encodedKey}: []`, options.indentSize);
    else if (isArrayOfPrimitives(firstValue))
      yield indentedListItem(depth, `${encodedKey}${encodeInlineArrayLine(firstValue, options.delimiter)}`, options.indentSize);
    else {
      yield indentedListItem(depth, `${encodedKey}${formatHeader(firstValue.length, { delimiter: options.delimiter })}`, options.indentSize);
      for (const item of firstValue)
        yield* encodeListItemValueLines(item, depth + 2, options);
    }
  } else if (isJsonObject(firstValue)) {
    yield indentedListItem(depth, `${encodedKey}:`, options.indentSize);
    if (!isEmptyObject(firstValue))
      yield* encodeObjectLines(firstValue, depth + 2, options);
  }
  if (restEntries.length > 0)
    yield* encodeObjectLines(Object.fromEntries(restEntries), depth + 1, options);
}
function* encodeListItemValueLines(value, depth, options) {
  if (isEncodablePrimitive(value))
    yield indentedListItem(depth, encodePrimitive(value, options.delimiter), options.indentSize);
  else if (isJsonArray(value)) {
    if (isArrayOfPrimitives(value))
      yield indentedListItem(depth, encodeInlineArrayLine(value, options.delimiter), options.indentSize);
    else {
      yield indentedListItem(depth, formatHeader(value.length, { delimiter: options.delimiter }), options.indentSize);
      for (const item of value)
        yield* encodeListItemValueLines(item, depth + 1, options);
    }
  } else if (isJsonObject(value))
    yield* encodeObjectAsListItemLines(value, depth, options);
}
function indentedLine(depth, content, indentSize) {
  return " ".repeat(indentSize * depth) + content;
}
function indentedListItem(depth, content, indentSize) {
  return indentedLine(depth, "- " + content, indentSize);
}
function applyReplacer(root, replacer) {
  const replacedRoot = replacer("", root, []);
  if (replacedRoot === undefined)
    return transformChildren(root, replacer, []);
  return transformReplaced(root, replacedRoot, replacer, []);
}
function transformReplaced(original, replaced, replacer, path) {
  if (isRawString(replaced) && !isEncodablePrimitive(original))
    return transformChildren(original, replacer, path);
  return transformChildren(normalizeValue(replaced), replacer, path);
}
function transformChildren(value, replacer, path) {
  if (isJsonObject(value))
    return transformObject(value, replacer, path);
  if (isJsonArray(value))
    return transformArray(value, replacer, path);
  return value;
}
function transformObject(obj, replacer, path) {
  const result = {};
  for (const [key, value] of Object.entries(obj)) {
    const childPath = [...path, key];
    const replacedValue = replacer(key, value, childPath);
    if (replacedValue === undefined)
      continue;
    setOwnProperty(result, key, transformReplaced(value, replacedValue, replacer, childPath));
  }
  return result;
}
function transformArray(arr, replacer, path) {
  const result = [];
  for (let i = 0;i < arr.length; i++) {
    const value = arr[i];
    const childPath = [...path, i];
    const replacedValue = replacer(String(i), value, childPath);
    if (replacedValue === undefined)
      continue;
    result.push(transformReplaced(value, replacedValue, replacer, childPath));
  }
  return result;
}
function encode(input, options) {
  return Array.from(encodeLines(input, options)).join(`
`);
}
function encodeLines(input, options) {
  const normalizedValue = normalizeValue(input);
  const resolvedOptions = resolveOptions(options);
  return encodeJsonValue(resolvedOptions.replacer ? applyReplacer(normalizedValue, resolvedOptions.replacer) : normalizedValue, resolvedOptions, 0);
}
function resolveOptions(options) {
  const delimiter = options?.delimiter ?? DEFAULT_DELIMITER;
  assertValidDelimiter(delimiter);
  return {
    indentSize: options?.indentSize ?? options?.indent ?? 2,
    delimiter,
    replacer: options?.replacer
  };
}

// src/toon.ts
function toon(data) {
  return encode(data, { delimiter: "\t" });
}

// src/cli.ts
var BOOLEAN_FLAGS = new Set(["full"]);
function parseArgs(argv) {
  const [command = "", ...rest] = argv;
  const positional = [];
  const flags = {};
  const set = (key, value) => {
    const existing = flags[key];
    if (existing === undefined || value === true)
      flags[key] = value;
    else if (Array.isArray(existing))
      existing.push(value);
    else
      flags[key] = [existing, value];
  };
  for (let i = 0;i < rest.length; i++) {
    const arg = rest[i] ?? "";
    if (arg.startsWith("--")) {
      const body = arg.slice(2);
      const eq = body.indexOf("=");
      if (eq >= 0)
        set(body.slice(0, eq), body.slice(eq + 1));
      else if (BOOLEAN_FLAGS.has(body))
        set(body, true);
      else
        set(body, rest[++i] ?? "");
    } else
      positional.push(arg);
  }
  return { command, positional, flags };
}
var arr = (v) => v === undefined || v === true ? [] : Array.isArray(v) ? v : [String(v)];
var str = (v) => typeof v === "string" ? v : Array.isArray(v) ? v[v.length - 1] : undefined;
function num(v) {
  const s = str(v);
  if (s === undefined)
    return;
  const n = Number(s);
  if (!Number.isFinite(n) || n <= 0)
    throw new Error("--limit must be a positive number");
  return n;
}
var LIST_TYPES = ["newest", "recent", "frequent", "random", "starred", "alphabeticalByName"];
var USAGE = `Usage:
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
var out = (v) => process.stdout.write(toon(v) + `
`);
async function run(argv, env) {
  const { command, positional, flags } = parseArgs(argv);
  if (!command || command === "help" || command === "--help") {
    process.stderr.write(USAGE + `
`);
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
        const type = str(flags.type);
        if (!q)
          throw new UsageError("search requires a query");
        if (!["artist", "album", "track"].includes(type))
          throw new UsageError("search requires --type artist|album|track");
        out({ type, results: await search(c, type, q, num(flags.limit)) });
        return 0;
      }
      case "albums": {
        const sort = str(flags.sort) ?? "newest";
        if (!LIST_TYPES.includes(sort))
          throw new UsageError(`--sort must be one of ${LIST_TYPES.join("|")}`);
        out({ sort, albums: await albums(c, sort, num(flags.limit)) });
        return 0;
      }
      case "album":
        if (!positional[0])
          throw new UsageError("album requires an albumId");
        out(await getAlbum(c, positional[0]));
        return 0;
      case "artist":
        if (!positional[0])
          throw new UsageError("artist requires an artistId");
        out(await getArtist(c, positional[0]));
        return 0;
      case "playlist": {
        const [sub, name] = positional;
        const items = arr(flags.items);
        if (sub === "list")
          out({ playlists: await listPlaylists(c) });
        else if (sub === "show" && name)
          out(await showPlaylist(c, name, num(flags.limit)));
        else if (sub === "create" && name)
          out(await createPlaylist(c, name, items));
        else if (sub === "add" && name)
          out(await addToPlaylist(c, name, items));
        else
          throw new UsageError("playlist list | show <name> | create <name> --items .. | add <name> --items ..");
        return 0;
      }
      case "scan":
        if (positional[0] === "status")
          out(await scanStatus(c));
        else
          out(await startScan(c, flags.full === true));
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
        throw new UsageError(`unknown command: ${command}
${USAGE}`);
    }
  } catch (err) {
    process.stderr.write(`Error: ${err instanceof Error ? err.message : String(err)}
`);
    if (err instanceof ConfigError || err instanceof UsageError)
      return 2;
    if (err instanceof ApiError)
      return 3;
    return 1;
  }
}

class UsageError extends Error {
}
if (import.meta.main) {
  process.exitCode = await run(process.argv.slice(2), process.env);
}
export {
  USAGE,
  parseArgs,
  run
};
