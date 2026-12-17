import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createSha256sumCommand } from "./index.js";

const hash = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";

// Recorded GNU coreutils 9.5 digest.c diagnostics in the C locale.
for (const [args, message] of [
  [["--unknown"], "unrecognized option '--unknown'"],
  [["-c", "-b"], "the --binary and --text options are meaningless when verifying checksums"],
  [["--tag", "--text"], "--tag does not support --text mode"],
] as const) {
  test(`sha256sum usage failure: ${args.join(" ")}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    let stdout = "", stderr = "";
    const result = await createSha256sumCommand().execute({
      command: "sha256sum", args: [...args], cwd: "/", env: {}, fs,
      stdin: (async function* () { assert.fail("usage failures must not consume stdin"); yield new Uint8Array(); })(),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      signal: new AbortController().signal,
    });
    assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
      exitCode: 1, stdout: "",
      stderr: `sha256sum: ${message}\nTry 'sha256sum --help' for more information.\n`,
    });
  });
}

test("sha256sum reports stdin and warnings while preserving valid records", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/good", new Uint8Array());
  let stdout = "", stderr = "";
  const result = await createSha256sumCommand().execute({
    command: "sha256sum", args: ["--check", "--warn"], cwd: "/", env: {}, fs,
    stdin: toByteSource(`${hash}  good\nbad\n${"0".repeat(64)}  good\n${hash}  missing\n`),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  assert.deepEqual({ exitCode: result.exitCode, stdout, stderr }, {
    exitCode: 1,
    stdout: "good: OK\ngood: FAILED\nmissing: FAILED open or read\n",
    stderr: "sha256sum: 'standard input': 2: improperly formatted SHA256 checksum line\n"
      + "sha256sum: missing: No such file or directory\n"
      + "sha256sum: WARNING: 1 line is improperly formatted\n"
      + "sha256sum: WARNING: 1 listed file could not be read\n"
      + "sha256sum: WARNING: 1 computed checksum did NOT match\n",
  });
  assert.deepEqual(await readFuseFile(fs, "/good"), new Uint8Array());
});
