import { describe, expect, test } from "bun:test";
import { parseArgs } from "./cli";
import { loadConfig, NavidromeClient, ConfigError, ApiError } from "./client";
import { createHash } from "node:crypto";

describe("parseArgs", () => {
  test("repeated flags become arrays, booleans take no value", () => {
    const p = parseArgs(["playlist", "add", "Mix", "--items", "a", "--items", "b"]);
    expect(p.positional).toEqual(["add", "Mix"]);
    expect(p.flags.items).toEqual(["a", "b"]);
    expect(parseArgs(["scan", "--full"]).flags.full).toBe(true);
  });
});

describe("loadConfig", () => {
  test("names every missing variable", () => {
    expect(() => loadConfig({})).toThrow(ConfigError);
    expect(() => loadConfig({})).toThrow(/NAVIDROME_URL, NAVIDROME_USER, NAVIDROME_PASS/);
  });
  test("strips trailing slash and defaults download dir", () => {
    const c = loadConfig({ NAVIDROME_URL: "https://x/", NAVIDROME_USER: "u", NAVIDROME_PASS: "p", HOME: "/h" });
    expect(c.baseUrl).toBe("https://x");
    expect(c.downloadDir).toBe("/h/Downloads/navidrome");
  });
});

describe("NavidromeClient", () => {
  const cfg = { baseUrl: "https://nd", user: "u", pass: "secret", downloadDir: "/tmp" };
  test("uses salted token auth and never sends the password", () => {
    const url = new URL(new NavidromeClient(cfg).url("ping", { id: ["1", "2"] }));
    const s = url.searchParams.get("s")!;
    expect(url.searchParams.get("t")).toBe(createHash("md5").update("secret" + s).digest("hex"));
    expect(url.toString()).not.toContain("secret");
    expect(url.searchParams.getAll("id")).toEqual(["1", "2"]);
  });
  test("maps Subsonic failures to ApiError with code", async () => {
    const fake = (async () =>
      new Response(JSON.stringify({ "subsonic-response": { status: "failed", error: { code: 40, message: "Wrong username or password" } } }))) as any;
    const err = await new NavidromeClient(cfg, fake).call("ping").catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe(40);
  });
});

describe("playlist batching", () => {
  test("create sends at most BATCH ids per request, then adds the rest", async () => {
    const { createPlaylist, BATCH } = await import("./commands");
    const calls: { endpoint: string; ids: number }[] = [];
    const fake = (async (u: string) => {
      const url = new URL(u);
      const endpoint = url.pathname.split("/").pop()!.replace(".view", "");
      calls.push({ endpoint, ids: url.searchParams.getAll("songId").length + url.searchParams.getAll("songIdToAdd").length });
      return new Response(JSON.stringify({ "subsonic-response": { status: "ok", playlist: { id: "p1" } } }));
    }) as any;
    const c = new NavidromeClient({ baseUrl: "https://nd", user: "u", pass: "p", downloadDir: "/tmp" }, fake);
    const ids = Array.from({ length: BATCH * 2 + 7 }, (_, i) => `s${i}`);
    const r = await createPlaylist(c, "Big", ids);
    expect(r.songs).toBe(ids.length);
    expect(calls.map((x) => x.endpoint)).toEqual(["createPlaylist", "updatePlaylist", "updatePlaylist"]);
    expect(calls.map((x) => x.ids)).toEqual([BATCH, BATCH, 7]);
  });
});
