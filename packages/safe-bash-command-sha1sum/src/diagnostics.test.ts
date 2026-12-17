import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createSha1sumCommand } from "./index.js";

const hash = "da39a3ee5e6b4b0d3255bfef95601890afd80709";

// Recorded GNU coreutils digest.c diagnostics in the C locale.
for (const [args, message] of [
  [["--unknown"], "unrecognized option '--unknown'"],
  [["--zero", "--check"], "the --zero option is not supported when verifying checksums"],
] as const) {
  test(`sha1sum usage failure: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createSha1sumCommand().execute({
      command: "sha1sum", args: [...args], cwd: "/", env: {}, fs,
      stdin: (async function* () { assert.fail("usage failures must not consume stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 1, stdout: "",
      stderr: `sha1sum: ${message}\nTry 'sha1sum --help' for more information.\n`,
    });
  });
}

test("sha1sum verification keeps successful records and GNU warning text", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/good", new Uint8Array());
  let stdout = "", stderr = "";
  const result = await createSha1sumCommand().execute({
    command: "sha1sum", args: ["--check"], cwd: "/", env: {}, fs,
    stdin: toByteSource(`${hash}  good\nbad\n${"0".repeat(40)}  good\n${hash}  missing\n`),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
    exitCode: 1,
    stdout: "good: OK\ngood: FAILED\nmissing: FAILED open or read\n",
    stderr: "sha1sum: missing: No such file or directory\n"
      + "sha1sum: WARNING: 1 line is improperly formatted\n"
      + "sha1sum: WARNING: 1 listed file could not be read\n"
      + "sha1sum: WARNING: 1 computed checksum did NOT match\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/good"), new Uint8Array());
});
