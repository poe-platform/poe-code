import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

// Recorded GNU Bash behavior; say prints its arguments followed by a newline.
for (const [source, stdout] of [
  ['fd=3; exec 3>orig; {fd}>out; say row >&"$fd"; say "fd=$fd orig=$(<orig) out=$(<out)"; : {next}>next; say "$next"', "fd=3 orig=row out=\n10\n"],
  ['fd=3; exec 3>orig; {fd}>out >&"$fd"; say "fd=$fd"; : {next}>next; say "$next"', "fd=3\n10\n"],
  ['{fd}>out; say "${fd-unset}"; : {next}>next; say "$next"', "unset\n10\n"],
  ['fd=3; exec 3>orig; : {fd}>out; say row >&"$fd"; say "fd=$fd orig=$(<orig) out=$(<out)"', "fd=10 orig= out=row\n"],
] as const) {
  test(`standalone named redirect binding: ${source}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(source);
    assert.equal(result.stdout, stdout);
    assert.equal(result.stderr, "");
    assert.equal(result.exitCode, 0);
  });
}

test("standalone named redirects truncate files and retain explicit assignments", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/out", new TextEncoder().encode("old content"));
  const result = await shell.exec('fd=3 {fd}>out; say "$fd"');
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
  assert.equal(result.exitCode, 0);
  assert.equal((await readFuseFile(fs, "/out")).byteLength, 0);
});

test("standalone named redirects restore bindings after a later redirect fails", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('fd=3; exec 3>orig; {fd}>out <missing; say "$?:$fd"; say row >&"$fd"; say "orig=$(<orig) out=$(<out)"');
  assert.equal(result.stdout, "1:3\norig=row out=\n");
  assert.ok(result.stderr.includes("missing: No such file or directory"));
  assert.equal(result.exitCode, 0);
});
