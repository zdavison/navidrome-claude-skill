import { createHash, randomBytes } from "node:crypto";

export interface NavidromeConfig {
  baseUrl: string;
  user: string;
  pass: string;
  downloadDir: string;
}

/** Read config from env. Throws naming what is missing. */
export function loadConfig(env: Record<string, string | undefined>): NavidromeConfig {
  const baseUrl = (env.NAVIDROME_URL ?? "").trim().replace(/\/+$/, "");
  const user = (env.NAVIDROME_USER ?? "").trim();
  const pass = env.NAVIDROME_PASS ?? "";
  const missing = [
    !baseUrl && "NAVIDROME_URL",
    !user && "NAVIDROME_USER",
    !pass && "NAVIDROME_PASS",
  ].filter(Boolean);
  if (missing.length)
    throw new ConfigError(
      `Missing ${missing.join(", ")}. Run \`bun run setup.ts\` in the skill directory.`,
    );
  const home = env.HOME ?? ".";
  const downloadDir = env.NAVIDROME_DOWNLOAD_DIR?.trim() || `${home}/Downloads/navidrome`;
  return { baseUrl, user, pass, downloadDir };
}

export class ConfigError extends Error {}
export class ApiError extends Error {
  constructor(message: string, public code?: number) {
    super(message);
  }
}

type Params = Record<string, string | number | boolean | (string | number)[] | undefined>;

/** Minimal Subsonic/OpenSubsonic API client (token + salt auth). */
export class NavidromeClient {
  constructor(private cfg: NavidromeConfig, private fetchFn: typeof fetch = fetch) {}

  url(endpoint: string, params: Params = {}): string {
    const salt = randomBytes(8).toString("hex");
    const token = createHash("md5").update(this.cfg.pass + salt).digest("hex");
    const q = new URLSearchParams({
      u: this.cfg.user,
      t: token,
      s: salt,
      v: "1.16.1",
      c: "pirate-navidrome-skill",
      f: "json",
    });
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined) continue;
      if (Array.isArray(v)) for (const item of v) q.append(k, String(item));
      else q.append(k, String(v));
    }
    return `${this.cfg.baseUrl}/rest/${endpoint}.view?${q}`;
  }

  async call<T = any>(endpoint: string, params: Params = {}): Promise<T> {
    const res = await this.fetchFn(this.url(endpoint, params));
    if (!res.ok) throw new ApiError(`HTTP ${res.status} from ${endpoint}`);
    const body = (await res.json()) as any;
    const r = body?.["subsonic-response"];
    if (!r) throw new ApiError(`Unexpected response from ${endpoint}`);
    if (r.status !== "ok")
      throw new ApiError(`${endpoint}: ${r.error?.message ?? "failed"}`, r.error?.code);
    return r as T;
  }

  /** Raw binary request (download/stream). */
  async raw(endpoint: string, params: Params = {}): Promise<Response> {
    const res = await this.fetchFn(this.url(endpoint, params));
    if (!res.ok) throw new ApiError(`HTTP ${res.status} from ${endpoint}`);
    const type = res.headers.get("content-type") ?? "";
    if (type.includes("json") || type.includes("xml")) {
      const text = await res.text();
      throw new ApiError(`${endpoint}: ${text.slice(0, 200)}`);
    }
    return res;
  }
}
