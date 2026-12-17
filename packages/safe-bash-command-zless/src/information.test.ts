import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createZlessCommand } from "./index.js";

// GNU gzip 1.12 zless handles only a leading --help/--version, before LESS.
// Other positions and pager diagnostics belong to less. Version identifies
// this implementation rather than claiming the native gzip version.
for (const option of ["--help", "--version"]) {
  test(`zless ${option} identifies the wrapper without reading input`, async () => {
    const fs = createMemoryFuseFileSystem();
    let stdout = "", stderr = "";
    try {
      const result = await createZlessCommand({ maxDecodedBytes: 1 }).execute({
        command: "zless", args: [option, "/missing.gz"], fs, cwd: "/",
        env: { LESS: "--unknown" }, signal: new AbortController().signal,
        stdin: (async function* () { assert.fail("Information read stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      assert.equal(stdout, option === "--help"
        ? "Usage: zless [OPTION]... [FILE]...\nLike 'less', but operate on the uncompressed contents of any compressed FILEs.\n\nOptions are the same as for 'less'.\n"
        : "zless (safe-bash virtual implementation)\n");
    } finally { await fs.destroy(); }
  });
}

for (const [args, expected, exitCode] of [
  [["-N", "--version"], "less (virtual-bash)\n", 0],
  [["-V"], "less (virtual-bash)\n", 0],
  [["-N", "--help"], "Usage: less [-Ns] [+LINE|+G|+/PATTERN] [++COMMAND] [FILE...]\n", 0],
  [["--unknown", "--help"], "less: unsupported option: --unknown\n", 1],
  [["--", "--help"], "literal filename\n", 0],
] as const) {
  test(`zless delegates ${args.join(" ")} to less`, async () => {
    const fs = createMemoryFuseFileSystem();
    const contents = new TextEncoder().encode("literal filename\n");
    let stdout = "", stderr = "";
    try {
      await writeFuseFile(fs, "/--help", contents);
      const result = await createZlessCommand().execute({
        command: "zless", args, fs, cwd: "/", env: {}, signal: new AbortController().signal,
        stdin: (async function* () { assert.fail("Pager read stdin"); yield new Uint8Array(); })(),
        stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      assert.deepEqual({ stdout, stderr, exitCode: result.exitCode }, {
        stdout: exitCode ? "" : expected, stderr: exitCode ? expected : "", exitCode,
      });
      assert.deepEqual(await readFuseFile(fs, "/--help"), contents);
    } finally { await fs.destroy(); }
  });
}
