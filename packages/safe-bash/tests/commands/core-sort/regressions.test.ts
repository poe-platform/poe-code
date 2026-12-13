import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { chunks, run } from "../helpers.js";

const native = JSON.parse(await readFile(new URL("native.json", import.meta.url), "utf8")) as { observations: { name: string; args: string[]; stdin: string; stdout: string; stderr: string; exitCode: number }[] };

for (const row of native.observations) test(`sort GNU9.7 byte equality: ${row.name}`, async () => {
  for (const width of [1, 1024]) {
    const actual = await run("sort", row.args, { stdin: chunks(Buffer.from(row.stdin, "base64"), width), env: { LC_ALL: "C" } });
    assert.equal(actual.stdoutBytes.toString("base64"), row.stdout); assert.equal(actual.stderrBytes.toString("base64"), row.stderr); assert.equal(actual.exitCode, row.exitCode);
  }
});
