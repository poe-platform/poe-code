import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

interface Recording {
  id: number;
  name: string;
  source: string;
  stdin: string;
  stdout: string;
  stderr: string;
  status: number;
  requiresController: boolean;
}

const recordings: Recording[] = JSON.parse(readFileSync(new URL("./primary53-reference.json", import.meta.url), "utf8"));

export function primaryJobReference(id: Recording["id"]) {
  const record = recordings.find(entry => entry.id === id);
  assert.ok(record, `Missing recorded Bash 5.3 primary53 case ${id}`);
  return {
    ...structuredClone(record),
    stdin: Buffer.from(record.stdin, "hex"),
    stdout: Buffer.from(record.stdout, "hex"),
    stderr: Buffer.from(record.stderr, "hex"),
  };
}
