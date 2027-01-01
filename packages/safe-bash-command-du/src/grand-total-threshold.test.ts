import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { evalSyncDu } from "./index.js";
import { metadata, run } from "./test-helpers.js";

// GNU du applies thresholds to ordinary entries, never the requested grand total.
for (const [size, flags, stdout] of [
  [1, ["-c", "--threshold=2"], "1\ttotal\n"],
  [0, ["--total", "--threshold=1"], "0\ttotal\n"],
  [2, ["-c", "--threshold=-1"], "2\ttotal\n"],
  [1025, ["-ch", "--threshold=2048"], "1.1K\ttotal\n"],
  [1025, ["-ch", "--threshold=-1024"], "1.1K\ttotal\n"],
  [0, ["--inodes", "-c", "--threshold=2"], "1\ttotal\n"],
  [1, ["-c0", "--threshold=2"], "1\ttotal\0"],
  [1, ["--threshold=2"], ""],
  [2, ["--threshold=-1"], ""],
  [1, ["-c", "--threshold=0"], "1\t/file\n1\ttotal\n"],
] as const) {
  const args = ["--apparent-size", "-B1", ...flags, "/file"];
  test(`direct du grand total: size=${size} ${flags.join(" ")}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/file", new Uint8Array(size));
      assert.deepEqual(await run(args, {}, { fs }), { exitCode: 0, stdout, stderr: "" });
    } finally { await fs.destroy(); }
  });
  test(`sync du grand total: size=${size} ${flags.join(" ")}`, () => {
    assert.equal(evalSyncDu(args, "/", {}, path => path === "/file" ? { type: "file", size } : undefined, true), stdout);
  });
}

test("du prints a zero grand total when every operand is excluded", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", Uint8Array.of(120));
    assert.deepEqual(await run(["-bc", "--threshold=2", "--exclude=*", "/file"], {}, { fs }), {
      exitCode: 0, stdout: "0\ttotal\n", stderr: "",
    });
  } finally { await fs.destroy(); }
});

test("du still suppresses an incomplete grand total", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/file", Uint8Array.of(120));
    const result = await run(["-bc", "--threshold=2", "/file"], {}, {
      fs: metadata(fs, stat => ({ ...stat, size: -1n })),
    });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /apparent size invalid; total suppressed/u);
  } finally { await fs.destroy(); }
});
