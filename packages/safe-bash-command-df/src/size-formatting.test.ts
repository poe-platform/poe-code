import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createDfCommand, evalSyncDf } from "./index.js";

// GNU coreutils 9.7 human_options/human_readable: upward rounding,
// a single decimal below ten scaled units, and unsigned 64-bit block sizes.
// Expected values are source-derived for configured VFS counters.
const cases: { args: string[]; bytes: number; expected: string; env?: Record<string, string> }[] = [
  ...([
    [0, "0"], [1023, "1023"], [1024, "1.0K"], [1025, "1.1K"],
    [10137, "9.9K"], [10138, "10K"], [10240, "10K"], [1047552, "1023K"], [1048575, "1.0M"],
    [-1025, "-1.1K"],
  ] as const).map(([bytes, expected]) => ({ args: ["-h"], bytes, expected })),
  ...([
    [999, "999"], [1000, "1.0k"], [1001, "1.1k"], [9901, "10k"],
    [999000, "999k"], [999999, "1.0M"], [1100000, "1.1M"],
  ] as const).map(([bytes, expected]) => ({ args: ["-H"], bytes, expected })),
  ...["E", "Z", "Y", "R", "Q"].flatMap((unit, i) => [
    { args: ["-h"], bytes: 1024 ** (i + 6), expected: `1.0${unit}` },
    { args: ["-H"], bytes: 1000 ** (i + 6), expected: `1.0${unit}` },
  ]),
  { args: ["-Bhuman-readable"], bytes: 1025, expected: "1.1K" },
  { args: ["--block-size=si"], bytes: 1001, expected: "1.1k" },
  { args: ["-B", "1E"], bytes: 1025, expected: "1" },
  { args: ["-B", "15E"], bytes: 1025, expected: "1" },
  { args: ["-B18446744073709551615"], bytes: 2 ** 64, expected: "2" },
  { args: ["-B'1"], bytes: 12345, env: { LC_ALL: "en_US.UTF-8" }, expected: "12,345" },
  { args: ["-B'1"], bytes: 12345, env: { LC_NUMERIC: "de_DE.UTF-8", LANG: "en_US.UTF-8" }, expected: "12.345" },
  { args: ["-B'1"], bytes: 12345, env: { LC_ALL: "C", LC_NUMERIC: "de_DE.UTF-8" }, expected: "12345" },
  { args: ["-B1"], bytes: 12345, env: { LANG: "en_US.UTF-8" }, expected: "12345" },
  { args: ["-B'1", "-k"], bytes: 12345 * 1024, env: { LANG: "en_US.UTF-8" }, expected: "12345" },
  { args: ["-h"], bytes: 1025, env: { LANG: "de_DE.UTF-8" }, expected: "1,1K" },
  { args: ["-h"], bytes: 1024, env: { LC_ALL: "", LANG: "de_DE.UTF-8" }, expected: "1,0K" },
  { args: ["-h"], bytes: 1025, env: { LC_ALL: "C.UTF-8", LANG: "de_DE.UTF-8" }, expected: "1.1K" },
  { args: ["-h"], bytes: 1025, env: { LC_ALL: "invalid_locale" }, expected: "1.1K" },
  { args: [], bytes: 12345, env: { DF_BLOCK_SIZE: "'1", LANG: "en_US.UTF-8" }, expected: "12,345" },
  { args: ["--block-size='human-readable"], bytes: 1023 * 1024, env: { LANG: "en_US.UTF-8" }, expected: "1,023K" },
  { args: [], bytes: 1025, env: { BLOCK_SIZE: "'human-readable", LANG: "de_DE.UTF-8" }, expected: "1,1K" },
  { args: [], bytes: 1001, env: { BLOCKSIZE: "'si", LANG: "de_DE.UTF-8" }, expected: "1,1k" },
];

for (const { args: flags, bytes, expected, env = {} } of cases) {
  test(`df size ${bytes} ${flags.join(" ")} ${JSON.stringify(env)}`, async () => {
    const mounts = [{ source: "disk", fstype: "vfs", target: "/", totalBytes: 1,
      usedBytes: bytes, availableBytes: 0, totalInodes: 12345, usedInodes: 0 }];
    const before = structuredClone(mounts);
    const command = createDfCommand({ mounts });
    const args = [...flags, "--output=used", "--total"];
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await command.execute({
        command: "df", args, cwd: "/", env,
        fs: new Proxy(fs, { get() { assert.fail("configured mounts must not access the filesystem"); } }),
        stdin: toByteSource(""), signal: new AbortController().signal,
        stdout: { async write(value) { stdout += new TextDecoder().decode(value); } },
        stderr: { async write(value) { stderr += new TextDecoder().decode(value); } },
      });
      assert.deepEqual({ exitCode: result.exitCode, stderr }, { exitCode: 0, stderr: "" });
      const width = Math.max(5, expected.length);
      assert.equal(stdout, `${"Used".padStart(width)}\n${expected.padStart(width)}\n${expected.padStart(width)}\n`);
      assert.equal(evalSyncDf(args, "/", env, () => assert.fail("unexpected inspection"), command.execute), stdout);
      assert.deepEqual(mounts, before);
    } finally { await fs.destroy(); }
  });
}

test("df groups inode columns and totals without applying the block divisor", () => {
  const command = createDfCommand({ mounts: [{ source: "disk", fstype: "vfs", target: "/",
    totalBytes: 1, usedBytes: 0, totalInodes: 12345, usedInodes: 1000, availableInodes: 11345 }] });
  assert.equal(evalSyncDf(["-B'1K", "--output=itotal,iused,iavail", "--total"], "/", { LANG: "en_US.UTF-8" },
    () => assert.fail("unexpected inspection"), command.execute),
  "Inodes IUsed  IFree\n12,345 1,000 11,345\n12,345 1,000 11,345\n");
});
