import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

export interface ControlWrite {
  readonly fd: number;
  readonly method: "write" | "end";
  readonly hex: string;
}

interface ReferenceRecord {
  readonly fixture: string;
  readonly args: readonly string[];
  readonly inputHex: string | null;
  readonly writes: readonly ControlWrite[];
  readonly status: number;
  readonly stdoutHex: string;
  readonly stderrHex: string;
  readonly release?: {
    readonly markerHex: string;
    readonly minimumHoldMs: number;
    readonly events: readonly { readonly kind: string; readonly at: number; readonly hex?: string }[];
  };
}

interface Reference {
  readonly oracle: { readonly name: string; readonly executableSHA256: string; readonly locale: string };
  readonly historySHA256: string;
  readonly historicalFixtures: readonly { readonly file: string; readonly sha256: string }[];
  readonly records: readonly ReferenceRecord[];
}

const reference = JSON.parse(readFileSync(new URL("./primary-reference.json", import.meta.url), "utf8")) as Reference;

export function primaryReference(fixture: string, script: string, input?: string | Uint8Array, writes: readonly ControlWrite[] = []) {
  const args = ["--noprofile", "--norc", "-c", script, "shell"];
  const inputHex = input === undefined ? null : Buffer.from(input).toString("hex");
  const candidates = reference.records.filter(entry => entry.fixture === fixture && entry.inputHex === inputHex
    && JSON.stringify(entry.args) === JSON.stringify(args) && JSON.stringify(entry.writes) === JSON.stringify(writes));
  assert.ok(candidates.length, `Missing exact primary Bash 5.3 capture for ${fixture}: ${script}`);
  const selected = candidates[0]!;
  for (const candidate of candidates) assert.deepEqual(candidate, selected, "Duplicate captures must agree exactly");
  assert.ok(Number.isInteger(selected.status) && selected.status >= 0 && selected.status <= 255);
  for (const hex of [selected.stdoutHex, selected.stderrHex]) {
    assert.ok(hex.length <= 131072 && hex.length % 2 === 0);
    assert.ok([...hex].every(character => "0123456789abcdef".includes(character)));
  }
  return { status: selected.status, signal: null, stdout: Buffer.from(selected.stdoutHex, "hex"), stderr: Buffer.from(selected.stderrHex, "hex"), release: selected.release };
}
