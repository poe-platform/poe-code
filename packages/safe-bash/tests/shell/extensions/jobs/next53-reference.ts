import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

interface Recording {
  id: number | "R8" | "L1" | "L2";
  name: string;
  source: string;
  stdin: string;
  stdout: string;
  stderr: string;
  status: number;
  control: string;
  sourceControl: string;
  request: { argv: string[]; argv0: string; sourceHex: string; stdinHex: string; environment: Record<string, string>; gates: { fd: number; after: string; bytesHex: string }[] };
  qualification: { kind: string; deterministicGolden: boolean; productReplay: boolean; note: string };
  provenance: { sourceSHA256: string; [key: string]: unknown };
}

const recordings: Recording[] = JSON.parse(readFileSync(new URL("./next53-reference.json", import.meta.url), "utf8"));

export function nextJobReference(id: Recording["id"], request?: { readonly source: string; readonly stdin: Uint8Array }) {
  const record = recordings.find(entry => entry.id === id);
  assert.ok(record, `Missing recorded Bash 5.3 next53 case ${id}`);
  if (request) {
    assert.equal(request.source, record.source, "Unknown recorded source");
    assert.equal(Buffer.from(request.stdin).toString("hex"), record.stdin, "Unknown recorded stdin");
  }
  return {
    ...structuredClone(record),
    stdin: Buffer.from(record.stdin, "hex"),
    stdout: Buffer.from(record.stdout, "hex"),
    stderr: Buffer.from(record.stderr, "hex"),
    control: Buffer.from(record.control, "hex"),
    sourceControl: Buffer.from(record.sourceControl, "hex"),
  };
}
