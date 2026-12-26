import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { toByteSource } from "safe-bash-contracts";
import { run } from "./helpers.js";

// Recorded file/libmagic 5.45 output; tests do not require a host file binary.
for (const [flags, description] of [
  [[], "very short file (no magic)"],
  [["-b"], "very short file (no magic)"],
  [["-i"], "application/octet-stream; charset=binary"],
  [["--mime-type"], "application/octet-stream"],
  [["--mime-encoding"], "binary"],
] as const) {
  test(`file ${flags.join(" ")} classifies one-byte files, followed links and stdin`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/a", Buffer.from("a"));
      await symlinkFusePath(fs, "a", "/link");
      for (const [path, follow] of [["a", []], ["link", ["-L"]], ["-", []]] as const) {
        const result = await run([...flags, ...follow, path], {}, { fs, stdin: toByteSource("a") });
        const prefix = flags[0] === "-b" ? "" : `${path === "-" ? "/dev/stdin" : path}: `;
        assert.equal(result.stdout, `${prefix}${description}\n`);
        assert.equal(result.exitCode, 0);
        assert.equal(result.stderr, "");
      }
    } finally { await fs.destroy(); }
  });
}

test("file keeps two-byte printable files as text", async () => {
  const result = await run(["-bi", "-"], {}, { stdin: toByteSource("ab") });
  assert.equal(result.stdout, "text/plain; charset=us-ascii\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
});
