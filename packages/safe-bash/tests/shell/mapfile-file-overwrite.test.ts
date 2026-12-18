import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { basicCommands } from "../../src/commands/basic.js";
import { setup } from "./helpers.js";

// Recorded GNU Bash 5.2.21 behavior with LC_ALL=C; no native shell is run here.
for (const { name, replace, contents, value, status } of [
  { name: "overwrite", replace: "echo c >out; echo d >>out; echo e >>out", contents: "c\nd\ne\n", value: ["d", "e"], status: 0 },
  { name: "truncate", replace: ": >out", contents: "", value: ["", ""], status: 1 },
]) {
  // One record ends the asynchronous path; two also exercise buffered sync reads.
  for (const count of [1, 2]) {
    test(`bounded mapfile ${name} resumes at the consumed offset after ${count} records`, async context => {
      const { shell, fs } = setup();
      context.after(() => shell.dispose());
      for (const command of basicCommands()) shell.register(command);
      const result = await shell.exec(`echo a >out; echo b >>out; echo stale >>out; exec 3<out 4<&3; mapfile -n${count} -u3 arr; mapped=$?; ${replace}; read -u4 y; status=$?; echo "$status $y"; args "$mapped" "\${arr[@]}"; exit "$status"`, { env: { LC_ALL: "C" } });
      assert.equal(result.stdout, `${status} ${value[count - 1]}\n${JSON.stringify(["0", ...["a\n", "b\n"].slice(0, count)])}`);
      assert.equal(result.stderr, "");
      assert.equal(result.exitCode, status);
      assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out")), contents);
    });
  }
}

test("bounded readarray refreshes regular-file input before the next mapfile", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec("echo a >out; echo b >>out; exec 3<>out; readarray -tn1 -u3 arr; echo c >out; echo d >>out; mapfile -t -u3 rest; args \"${arr[@]}\" \"${rest[@]}\"");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["a","d"]', ""]);
});

for (const { name, replace, contents, expected } of [
  { name: "overwrite", replace: "say a >rows; say b >>rows; say x >>rows; say y >>rows", contents: "a\nb\nx\ny\n", expected: ["a", "b", "x", "y"] },
  { name: "truncate", replace: ": >rows", contents: "", expected: ["a", "b"] },
]) {
  test(`running mapfile observes callback ${name} at the consumed offset`, async context => {
    const { shell, fs } = setup({ limits: { maxInputBytes: 8 } });
    context.after(() => shell.dispose());
    await writeFuseFile(fs, "/rows", new TextEncoder().encode("a\nb\nc\nd\n"));
    const result = await shell.exec(`cb() { if [[ $1 = 1 ]]; then ${replace}; fi; }; mapfile -tc1 -C cb arr <rows; args "$?" "\${arr[@]}"`);
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, JSON.stringify(["0", ...expected]), ""]);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/rows")), contents);
  });
}

test("mapfile callback reads rewritten input through a shared descriptor", async context => {
  const { shell, fs } = setup({ limits: { maxInputBytes: 8 } });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/rows", new TextEncoder().encode("a\nb\nc\nd\n"));
  const result = await shell.exec('exec 3<rows 4<&3; cb() { if [[ $1 = 1 ]]; then say a >rows; say b >>rows; say x >>rows; say y >>rows; read -u4 consumed; fi; }; mapfile -tc2 -C cb -u3 arr; args "$?" "$consumed" "${arr[@]}"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["0","x","a","b","y"]', ""]);
});

test("mapfile callbacks retain unread pipe records", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  const result = await shell.exec('{ say a; say b; say c; say d; } | { cb() { if [[ $1 = 1 ]]; then read consumed; fi; }; mapfile -tc1 -C cb arr; args "$?" "$consumed" "${arr[@]}"; }');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["0","c","a","b","d"]', ""]);
});

test("bounded mapfile preserves unread pipe records", async context => {
  const { shell } = setup();
  context.after(() => shell.dispose());
  for (const command of basicCommands()) shell.register(command);
  const result = await shell.exec("{ echo a; echo b; echo c; } | { mapfile -tn2 arr; read y; status=$?; args \"${arr[@]}\" \"$y\"; exit \"$status\"; }");
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["a","b","c"]', ""]);
});

test("full mapfile keeps read-ahead throughout the pass", async context => {
  const { shell, fs } = setup({ limits: { maxInputBytes: 2000 } });
  context.after(() => shell.dispose());
  await writeFuseFile(fs, "/rows", new TextEncoder().encode("x\n".repeat(1000)));
  const read = context.mock.method(fs, "read");
  const getattr = context.mock.method(fs, "getattr");
  const result = await shell.exec('mapfile -t arr <rows; args "${#arr[@]}" "${arr[0]}" "${arr[999]}"');
  assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, '["1000","x","x"]', ""]);
  assert.equal(read.mock.callCount(), 2);
  assert.ok(getattr.mock.callCount() < 10, `${getattr.mock.callCount()} metadata reads`);
});
