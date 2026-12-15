import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 results with LC_ALL=C; no native shell is run here.
for (const { name, replace, expected, contents, status } of [
  { name: "overwrite", replace: "echo new >out", expected: "ew", contents: "new\n", status: 0 },
  { name: "truncate", replace: ": >out", expected: "", contents: "", status: 1 },
]) {
  for (const descriptor of ["3<out", "3<>out", "3<out 4<&3"]) {
    test(`file input ${name} resumes at the consumed offset (${descriptor})`, async context => {
      const { shell, fs } = setup();
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.commands.register(command);
      const next = descriptor.includes("4") ? 4 : 3;
      const result = await shell.exec(`echo old >out; exec ${descriptor}; read -N1 x <&3; ${replace}; read y <&${next}; status=$?; echo "$y"; [[ "$x" == o ]] || exit 99; exec 3<&-; exit "$status"`, { env: { LC_ALL: "C" } });
      assert.equal(result.stdout, `${expected}\n`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, status);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), contents);
    });
  }
}

test("file input does not retain read-ahead after a full line", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec('echo old >out; echo stale >>out; { read x; echo new >out; echo fresh >>out; read y; status=$?; echo "$x/$y"; exit "$status"; } <out');
  assert.equal(result.stdout, "old/fresh\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), "new\nfresh\n");
});

test("file read-ahead does not charge unread bytes again between reads", async context => {
  const { shell } = setup({ limits: { maxInputBytes: 6 } });
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec('echo abcde >out; exec 3<out; read -N1 x <&3; read -N1 y <&3; read z <&3; echo "$x/$y/$z"');
  assert.equal(result.stdout, "a/b/cde\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});

test("pipe input preserves unread buffered bytes between readers", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.commands.register(command);
  const result = await shell.exec('echo old | { read -N1 x; read y; status=$?; echo "$x/$y"; exit "$status"; }');
  assert.equal(result.stdout, "o/ld\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
});
