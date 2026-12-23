#!/usr/bin/env bun
/**
 * Interactive setup for the Navidrome skill. Prompts for the server URL,
 * username, password and download directory, optionally verifies the login,
 * and writes a `.env` (chmod 600) next to this script. Run: `bun run setup.ts`.
 */
import { existsSync } from "node:fs";
import { writeFile, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { loadConfig, NavidromeClient } from "./src/client";

export function renderEnvFile(vars: Record<string, string>): string {
  return (
    Object.entries(vars)
      .map(([key, value]) => `${key}="${value.replace(/"/g, '\\"')}"`)
      .join("\n") + "\n"
  );
}

export function parseEnvValue(content: string, key: string): string | undefined {
  const match = content.match(new RegExp(`^${key}="?(.*?)"?$`, "m"));
  return match ? match[1] : undefined;
}

export function hasConfig(
  env: Record<string, string | undefined>,
  envFileContent?: string,
): boolean {
  if (env.NAVIDROME_PASS) return true;
  if (envFileContent) {
    const value = parseEnvValue(envFileContent, "NAVIDROME_PASS");
    if (value) return true;
  }
  return false;
}

function readInput(query: string, mask = false): Promise<string> {
  return new Promise((resolve) => {
    process.stdout.write(query);
    const stdin = process.stdin;
    const wasRaw = stdin.isRaw ?? false;
    if (mask) stdin.setRawMode?.(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let input = "";
    const finish = () => {
      stdin.removeListener("data", onData);
      if (mask) {
        stdin.setRawMode?.(wasRaw);
        process.stdout.write("\n");
      }
      stdin.pause();
      resolve(input.trim());
    };
    const onData = (chunk: string) => {
      if (!mask) {
        const newline = chunk.indexOf("\n");
        if (newline >= 0) {
          input += chunk.slice(0, newline);
          finish();
        } else input += chunk;
        return;
      }
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") return finish();
        if (ch === "") {
          process.stdout.write("\n");
          process.exit(130);
        }
        if (ch === "" || ch === "\b") {
          if (input.length > 0) {
            input = input.slice(0, -1);
            process.stdout.write("\b \b");
          }
          continue;
        }
        input += ch;
        process.stdout.write("*");
      }
    };
    stdin.on("data", onData);
  });
}

async function main(): Promise<void> {
  const envPath = join(import.meta.dir, ".env");
  const defaultDir = join(homedir(), "Downloads", "navidrome");
  console.log("Navidrome skill setup\n");

  if (existsSync(envPath) && hasConfig({}, await readFile(envPath, "utf8"))) {
    const overwrite = await readInput(".env already exists with config. Overwrite? [y/N] ");
    if (overwrite.toLowerCase() !== "y") {
      console.log("Aborted; existing .env left unchanged.");
      return;
    }
  }

  const baseUrl = await readInput("Navidrome URL (e.g. https://music.example.com): ");
  const user = await readInput("Navidrome username: ");
  const pass = await readInput("Navidrome password (input hidden): ", true);
  if (!baseUrl || !user || !pass) {
    console.error("URL, username and password are all required. Aborted.");
    process.exit(1);
  }
  const dirInput = await readInput(`Download directory [${defaultDir}]: `);
  const downloadDir = dirInput || defaultDir;

  const verify = await readInput("Verify the login against Navidrome now? [Y/n] ");
  if (verify.toLowerCase() !== "n") {
    try {
      const c = new NavidromeClient(
        loadConfig({ NAVIDROME_URL: baseUrl, NAVIDROME_USER: user, NAVIDROME_PASS: pass }),
      );
      const r = await c.call("ping");
      console.log(`✓ Logged in (${r.type} ${r.serverVersion ?? ""}).`);
    } catch (err) {
      console.error(`✗ Verification failed: ${err instanceof Error ? err.message : String(err)}`);
      const save = await readInput("Save anyway? [y/N] ");
      if (save.toLowerCase() !== "y") {
        console.log("Aborted; nothing written.");
        process.exit(1);
      }
    }
  }

  await writeFile(
    envPath,
    renderEnvFile({
      NAVIDROME_URL: baseUrl,
      NAVIDROME_USER: user,
      NAVIDROME_PASS: pass,
      NAVIDROME_DOWNLOAD_DIR: downloadDir,
    }),
    { mode: 0o600 },
  );
  console.log(`\nWrote ${envPath} (permissions 600).`);
  console.log("Try: bun dist/cli.js albums --sort newest --limit 5");
}

if (import.meta.main) {
  main();
}
