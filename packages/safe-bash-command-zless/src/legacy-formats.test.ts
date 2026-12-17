import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { createZlessCommand } from "./index.js";

// GNU gzip 1.14 -dc: stdout ABBA, empty stderr, exit 0.
for (const [format, hex] of [
  ["pack", "1f1e00000004020100414285"],
  ["SCO LZH", "1fa0000420042430b700600000"],
] as const) {
  for (const maxDecodedBytes of [100, 4, 3]) test(`zless decodes ${format} within a ${maxDecodedBytes} byte budget`, async () => {
    const fs = createMemoryFuseFileSystem();
    const compressed = Buffer.from(hex, "hex");
    const output: Uint8Array[] = [];
    let stderr = "";
    try {
      await writeFuseFile(fs, "/legacy.z", compressed);
      const result = await createZlessCommand({ maxDecodedBytes }).execute({
        command: "zless", args: ["legacy.z"], fs, cwd: "/", env: {},
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { output.push(bytes.slice()); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (maxDecodedBytes >= 4) {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(Buffer.concat(output).toString(), "ABBA");
        assert.equal(stderr, "");
      } else {
        assert.equal(result.exitCode, 1);
        assert.equal(Buffer.concat(output).length, 0);
        assert.match(stderr, /decompression decoded byte limit exceeded/u);
      }
      assert.deepEqual(await readFuseFile(fs, "/legacy.z"), new Uint8Array(compressed));
    } finally { await fs.destroy(); }
  });
}
