import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type { CommandInput } from "safe-bash-contracts";
import { createGrepCommand } from "./index.js";

for (const [args, expected, offset] of [
  [["-am1", "alpha"], "alpha\n", 6],
  [["-am1", "-A1", "alpha"], "alpha\nbeta\n", 6],
  [["-avm1", "alpha"], "beta\n", 11],
  [["-acm1", "alpha"], "1\n", 6],
  [["-aom1", "alpha"], "alpha\n", 6],
  [["-am0", "alpha"], "", 0],
  [["-am1", "absent"], "", 17],
  [["-a", "."], "alpha\nbeta\ngamma\n", 17],
] as const) {
  for (const chunkSize of [3, 65536]) test(`grep ${args.join(" ")} preserves stdin position with ${chunkSize}-byte reads`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode("skip\nalpha\nbeta\ngamma\n");
    await writeFuseFile(fs, "/input", bytes);
    let position = 5, stdout = "", stderr = "";
    const stdinInput: CommandInput = {
      stat: await statFusePath(fs, "/input"),
      get position() { return position; },
      async read() {
        if (position === bytes.length) return { done: true, value: undefined };
        const value = bytes.subarray(position, position + chunkSize);
        position += value.length;
        return { done: false, value };
      },
      async seek(offset) { position = offset; },
    };
    const signal = new AbortController().signal;
    try {
      const result = await createGrepCommand().execute({
        command: "grep", args: [...args], cwd: "/", env: { LC_ALL: "C" }, fs, signal, stdinInput,
        stdin: { [Symbol.asyncIterator]: () => ({ next: () => stdinInput.read(chunkSize, signal) }) },
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, expected ? 0 : 1, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, expected);
      assert.equal(position, 5 + offset);
    } finally {
      await fs.destroy();
    }
  });
}

test("grep -m stops a nonseekable stream without reading its remaining chunks", async () => {
  const fs = createMemoryFuseFileSystem();
  let returned = false;
  try {
    const result = await createGrepCommand().execute({
      command: "grep", args: ["-am1", "alpha"], cwd: "/", env: {}, fs,
      signal: new AbortController().signal,
      stdin: (async function* () {
        try {
          yield new TextEncoder().encode("alpha\nbeta\n");
          assert.fail("must not read the next chunk after reaching max-count");
        } finally { returned = true; }
      })(),
      stdout: { async write() {} }, stderr: { async write() { assert.fail("unexpected diagnostic"); } },
    });
    assert.equal(result.exitCode, 0);
    assert.equal(returned, true);
  } finally {
    await fs.destroy();
  }
});
