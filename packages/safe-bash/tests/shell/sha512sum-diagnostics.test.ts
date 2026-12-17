import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";
import { createSha512sumCommand } from "../../src/commands/sha512sum/index.js";

const hash = "cf83e1357eefb8bdf1542850d66d8007d620e4050b5715dc83f4a921d36ce9ce47d0d13c5d85f2b0ff8318d2877eec2f63b931bd47417a81a538327af927da3e";

// Recorded GNU coreutils digest.c diagnostics in the C locale.
test("sha512sum exported command preserves GNU option failure status and valid output", async t => {
  const { shell, commands } = setup();
  t.after(() => shell.dispose());
  commands.register(createSha512sumCommand());
  for (const [args, message] of [
    ["--unknown", "unrecognized option '--unknown'"],
    ["-cz", "the --zero option is not supported when verifying checksums"],
  ]) {
    const result = await shell.exec(`sha512sum ${args}`);
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
      stdout: "", stderr: `sha512sum: ${message}\nTry 'sha512sum --help' for more information.\n`, exitCode: 1,
    });
  }
  const result = await shell.exec("sha512sum --binary");
  assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
    stdout: `${hash} *-\n`, stderr: "", exitCode: 0,
  });
});

for (const count of [1, 2]) {
  test(`sha512sum exported command formats ${count} verification warnings`, async t => {
    const { shell, commands, fs } = setup();
    t.after(() => shell.dispose());
    commands.register(createSha512sumCommand());
    for (const [name, content] of Object.entries({
      good: "", changed: "changed",
      sums: `${hash}  good\n` + `bad\n${hash}  changed\n${hash}  missing\n`.repeat(count),
    })) await writeFuseFile(fs, `/${name}`, new TextEncoder().encode(content));
    const result = await shell.exec("sha512sum --check --warn /sums");
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, exitCode: result.exitCode }, {
      stdout: "good: OK\n" + "changed: FAILED\nmissing: FAILED open or read\n".repeat(count),
      stderr: Array.from({ length: count }, (_, index) =>
        `sha512sum: /sums: ${2 + index * 3}: improperly formatted SHA512 checksum line\n`
        + "sha512sum: missing: No such file or directory\n").join("")
        + `sha512sum: WARNING: ${count} ${count === 1 ? "line is" : "lines are"} improperly formatted\n`
        + `sha512sum: WARNING: ${count} listed file${count === 1 ? "" : "s"} could not be read\n`
        + `sha512sum: WARNING: ${count} computed checksum${count === 1 ? "" : "s"} did NOT match\n`,
      exitCode: 1,
    });
  });
}
