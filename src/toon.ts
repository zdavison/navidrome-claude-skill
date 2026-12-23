import { encode } from "@toon-format/toon";

/**
 * Encode a value as TOON — the sole model-facing output format for this CLI.
 * Tab delimiter: titles/albums are comma-heavy, so tabs avoid per-field quoting.
 */
export function toon(data: unknown): string {
  return encode(data, { delimiter: "\t" });
}
