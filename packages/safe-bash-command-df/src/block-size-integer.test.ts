import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 human_options uses xstrtoumax with base 0.
// These counts are source-derived for a 10240-byte mount; no host df is run.
for (const [size, header, counts] of [
  ["010", "8-blocks", ["1280", "256", "1024"]],
  ["0x400", "1024-blocks", ["10", "2", "8"]],
  ["10", "10-blocks", ["1024", "205", "820"]],
  ["+1", "1-blocks", ["10240", "2048", "8192"]],
  ["+0X400", "1024-blocks", ["10", "2", "8"]],
  ["010K", "8K-blocks", ["2", "1", "1"]],
  ["0x1B", "27-blocks", ["380", "76", "304"]],
  ["0x2KiB", "2K-blocks", ["5", "1", "4"]],
  ["08", undefined, undefined],
  ["0x", undefined, undefined],
  ["+", undefined, undefined],
  ["0", undefined, undefined],
  ["-1", undefined, undefined],
  ["0x20000000000000", undefined, undefined],
  ["0400000000000000000", undefined, undefined],
  ["0x1fffffffffffffK", undefined, undefined],
] as const) {
  const routes: { name: string; args: string[]; env: Record<string, string>; option?: string }[] = [
    { name: "attached", args: [`-B${size}`], env: {}, option: "-B" },
    { name: "separate", args: ["-B", size], env: {}, option: "-B" },
    { name: "long", args: [`--block-size=${size}`], env: {}, option: "--block-size" },
    ...["DF_BLOCK_SIZE", "BLOCK_SIZE", "BLOCKSIZE"].map(name => ({ name, args: [], env: { [name]: size } })),
  ];
  for (const { name, args, env, option } of routes) {
    test(`df base-zero integer ${size} via ${name} in async and sync execution`, async () => {
      const command = createDfCommand({ mounts: [{ source: "disk", fstype: "vfs", target: "/",
        totalBytes: 10240, usedBytes: 2048, totalInodes: 10, usedInodes: 2 }] });
      const fs = new Proxy(createMemoryFuseFileSystem(), {
        get() { assert.fail("configured mounts and invalid arguments must not access the filesystem"); },
      });
      let stdout = "", stderr = "";
      const result = await command.execute({
        command: "df", args, cwd: "/", env, fs,
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      const sync = evalSyncDf(args, "/", env, () => assert.fail("unexpected inspection"), command.execute);
      if (header === undefined && option) {
        assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
          exitCode: 1, stdout: "", stderr: `df: invalid ${option} argument '${size}'\n`,
        });
        assert.equal(sync, undefined);
      } else {
        // Invalid environment defaults retain the normal 1024-byte block size.
        assert.equal(result.exitCode, 0);
        assert.equal(stderr, "");
        const [heading, row] = stdout.trim().split("\n").map(line => line.split(" ").filter(Boolean));
        assert.equal(heading![1], header ?? "1K-blocks");
        assert.deepEqual(row, ["disk", ...(counts ?? ["10", "2", "8"]), "20%", "/"]);
        assert.equal(sync, stdout);
      }
    });
  }
}
