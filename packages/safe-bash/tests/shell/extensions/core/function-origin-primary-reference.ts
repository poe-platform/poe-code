import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

interface Reference {
  oracle: { name: string; executableSHA256: string };
  fixtures: { file: string; sha256: string }[];
  records: {
    name: string;
    args: string[];
    argv0: string | null;
    inputHex: string | null;
    expected: { status: number; stdoutHex: string; stderrHex: string };
  }[];
}

const reference = JSON.parse(readFileSync(new URL("./function-origin-primary-reference.json", import.meta.url), "utf8")) as Reference;

export function primaryReference(name: string, script: string, options: { stdin?: boolean; name?: string; argv0?: string } = {}) {
  const record = reference.records.find(entry => entry.name === name);
  assert.ok(record, `Missing primary Bash 5.3 reference: ${name}`);
  assert.deepEqual(record.args, options.stdin ? ["--noprofile", "--norc"] : ["--noprofile", "--norc", "-c", script, options.name ?? "shell"]);
  assert.equal(record.inputHex, options.stdin ? Buffer.from(script).toString("hex") : null);
  assert.equal(record.argv0, options.argv0 ?? null);
  return { status: record.expected.status, stdout: Buffer.from(record.expected.stdoutHex, "hex"), stderr: Buffer.from(record.expected.stderrHex, "hex") };
}
