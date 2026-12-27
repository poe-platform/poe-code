import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createGrepCommand } from "./index.js";

test("absent literal candidates scan at most one input length", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const bytes = new TextEncoder().encode("ordinary log line\n".repeat(256));
  const indexOf = Uint8Array.prototype.indexOf;
  let searched = 0;
  t.mock.method(Uint8Array.prototype, "indexOf", function (this: Uint8Array, value: number, from = 0) {
    const result = indexOf.call(this, value, from);
    if (value === 69) searched += (result < 0 ? this.length : result + 1) - from;
    return result;
  });
  const result = await createGrepCommand().execute({
    command: "grep", args: ["ERROR"], cwd: "/", env: {}, fs,
    stdin: (async function* () { yield bytes; })(),
    stdout: { async write() { assert.fail("no match expected"); } },
    stderr: { async write() { assert.fail("no diagnostic expected"); } },
    signal: new AbortController().signal,
  });
  assert.equal(result.exitCode, 1);
  assert.ok(searched <= bytes.length, `searched ${searched} bytes for ${bytes.length} input bytes`);
});

for (const locale of ["C", "C.UTF-8"]) {
  for (const chunkSize of [1, 7, 65536]) {
    test(`literal candidates preserve line boundaries in ${locale}, ${chunkSize}-byte chunks`, async t => {
      const fs = createMemoryFuseFileSystem();
      t.after(() => fs.destroy());
      const bytes = new TextEncoder().encode("no match\nER\nROR\nEERROERROR\nERROR ERROR\nlast ERROR");
      let stdout = "", stderr = "";
      const result = await createGrepCommand({ maxLineBytes: 32 }).execute({
        command: "grep", args: ["ERROR"], cwd: "/", env: { LC_ALL: locale }, fs,
        stdin: (async function* () {
          for (let start = 0; start < bytes.length; start += chunkSize) yield bytes.subarray(start, start + chunkSize);
        })(),
        stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
        stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
        signal: new AbortController().signal,
      });
      assert.deepEqual({ ...result, stdout, stderr }, {
        exitCode: 0, stdout: "EERROERROR\nERROR ERROR\nlast ERROR\n", stderr: "",
      });
    });
  }
}
