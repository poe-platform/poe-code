import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

interface Reference {
  schemaVersion: number;
  oracle: { name: string; executableSHA256: string };
  fixtures: { file: string; sha256: string }[];
  records: {
    fixture: string;
    captureIndex: number;
    args: string[];
    argv0: null;
    inputHex: string | null;
    expected: { status: number; stdoutHex: string; stderrHex: string };
  }[];
}

const reference = JSON.parse(readFileSync(new URL("./primary-reference.json", import.meta.url), "utf8")) as Reference;

export function primaryReference(fixtureURL: string, script: string, input?: string) {
  const fixture = reference.fixtures.find(entry => new URL(entry.file, import.meta.url).href === fixtureURL);
  assert.ok(fixture, "Unknown primary mapfile fixture");
  const inputHex = input === undefined ? null : Buffer.from(input).toString("hex");
  const record = reference.records.find(entry => entry.fixture === fixture.file && entry.args[3] === script && entry.inputHex === inputHex);
  assert.ok(record, "Missing exact GNU Bash 5.3 mapfile request");
  assert.deepEqual(record.args, ["--noprofile", "--norc", "-c", script, "shell"]);
  assert.equal(record.argv0, null);
  assert.equal(record.inputHex, inputHex);
  return { status: record.expected.status, stdout: Buffer.from(record.expected.stdoutHex, "hex"), stderr: Buffer.from(record.expected.stderrHex, "hex") };
}
