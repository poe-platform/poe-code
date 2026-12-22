import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const declaration of [
  "x=(8 3); declare -n slot='x[1]'",
  "declare -A x=([input]=3); declare -n slot='x[input]'",
  "x=(3 8); declare -n slot=x",
  "slot=3",
]) {
  test(`named input close resolves the descriptor: ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`exec 3<<< first; ${declaration}; exec {slot}<&-; say "closed $?"; if read -u 3 v; then say "processed $v"; else say finished; fi`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "closed 0\nfinished\n");
    assert.equal(result.stderr, "shell: line 1: read: 3: invalid file descriptor: Bad file descriptor\n");
  });
}

test("named input close resolves an allocated descriptor stored in an array element", async context => {
  const { shell, fs } = setup();
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/data", new TextEncoder().encode("first\n"));
  const result = await shell.exec(`x=(8); declare -n slot='x[1]'; exec {slot}<data; saved=$slot; exec {slot}<&-; say "closed $? $saved"; if read -u "$saved" v; then say "processed $v"; else say finished; fi`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "closed 0 10\nfinished\n");
  assert.equal(result.stderr, "shell: line 1: read: 10: invalid file descriptor: Bad file descriptor\n");
});

test("named input close evaluates the referenced subscript once", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`exec 3<<< first; x=(8 3); i=1; declare -n slot='x[i++]'; exec {slot}<&-; say "closed $? index $i"; if read -u 3 v; then say "processed $v"; else say finished; fi`);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "closed 0 index 2\nfinished\n");
  assert.equal(result.stderr, "shell: line 1: read: 3: invalid file descriptor: Bad file descriptor\n");
});

for (const close of [": {slot}<&-", "exec {slot}<&- 2>&99"]) {
  test(`named input close restores the descriptor after temporary or failed redirects: ${close}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`exec 3<<< first; x=(8 3); declare -n slot='x[1]'; ${close}; say "status $?"; read -u 3 v; say "$v"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, `status ${close.startsWith("exec") ? 1 : 0}\nfirst\n`);
    assert.equal(result.stderr, close.startsWith("exec") ? "shell: line 1: 99: Bad file descriptor\n" : "");
  });
}

for (const declaration of ["unset slot", "x=(8); declare -n slot='x[1]'", "slot=invalid", "slot=256"]) {
  test(`named input close rejects invalid descriptors with nounset: ${declaration}`, async context => {
    const { shell } = setup();
    context.after(() => shell.dispose());
    const result = await shell.exec(`set -u; ${declaration}; exec {slot}<&-; say "status $?"`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "status 1\n");
    assert.equal(result.stderr, "shell: line 1: slot: ambiguous redirect\n");
  });
}
