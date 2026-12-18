import assert from "node:assert/strict";
import test from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { setup } from "./helpers.js";

for (const { name, change, expected } of [
  { name: "truncated", change: ": >job", expected: '["1",""]' },
  { name: "unchanged", change: ":", expected: '["0","payload"]' },
  { name: "overwritten", change: "say 'exit 0\nfresh' >job", expected: '["0","fresh"]' },
]) {
  test(`bash -s returns ${name} seekable stdin at the consumed offset`, async context => {
    const { shell, fs } = setup({ limits: { maxInputBytes: 15 } });
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/job", new TextEncoder().encode("exit 0\npayload\n"));
    const result = await shell.exec(`exec 3<job; bash -s <&3; ${change}; read -u3 x; args "$?" "$x"`, { env: { LC_ALL: "C" } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
  });
}

test("bash -s preserves unread pipe bytes when returning to its caller", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec(`say 'exit 7\npayload' | { bash -s; args "$?"; read x; args "$?" "$x"; }`);
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["7"]["0","payload"]', ""]);
});
