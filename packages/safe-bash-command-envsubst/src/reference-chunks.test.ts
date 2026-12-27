import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createEnvsubstCommand } from "./index.js";

for (const name of ["A", "Ab_012", "A".repeat(33), "A".repeat(34)]) {
  test(`envsubst preserves ${name.length}-byte names across every input split`, async () => {
    const input = Buffer.from(`é $${name} \${${name}} $${name}😀`);
    for (let split = 1; split < input.length; split++) {
      let lookups = 0;
      const env = { get [name]() { return String(++lookups); } };
      const chunks: Uint8Array[] = [];
      const result = await createEnvsubstCommand().execute({
        command: "envsubst", args: [], cwd: "/", env, fs: createMemoryFuseFileSystem(),
        signal: new AbortController().signal,
        stdin: { async *[Symbol.asyncIterator]() { yield input.subarray(0, split); yield input.subarray(split); } },
        stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
        stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(lookups, 3);
      assert.equal(Buffer.concat(chunks).toString(), "é 1 2 3😀");
    }
  });
}
