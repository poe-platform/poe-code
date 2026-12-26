import assert from "node:assert/strict";
import test from "node:test";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {writeFuseFile} from "@poe-code/safe-fs/runtime-core";
import {RustWasmBash} from "./index.js";

test("Wasm wc preserves empty files0 lists, records, and totals", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/a", Buffer.from("A"));
  await writeFuseFile(fs, "/b", Buffer.from("BC"));
  const bash = new RustWasmBash({fs, cwd: "/", forceNative: true});
  try {
    // Recorded GNU wc outputs; no host command is used by this test.
    for (const [list, rows, total, auto, errors] of [
      ["", "", "0", false, []],
      ["\0", "", "0", false, [1]],
      ["\0a\0", "1 a\n", "1", true, [1]],
      ["a\0\0", "1 a\n", "1", true, [2]],
      ["a\0\0b\0", "1 a\n2 b\n", "3", true, [2]],
      ["\0\0", "", "0", true, [1, 2]],
      ["a\0\0\0b\0", "1 a\n2 b\n", "3", true, [2, 3]],
      ["a\0", "1 a\n", "1", false, []],
      ["a", "1 a\n", "1", false, []],
      ["a\0b\0", "1 a\n2 b\n", "3", true, []],
      ["a\0b", "1 a\n2 b\n", "3", true, []],
    ]) {
      await writeFuseFile(fs, "/list0", Buffer.from(list));
      for (const source of ["list0", "-"]) {
        for (const mode of ["auto", "never", "always", "only"]) {
          const command = `wc -c --files0-from=${source} --total=${mode}`;
          const result = await bash.exec(command, {stdin: source === "-" ? list : "unused stdin"});
          const stdout = mode === "only" ? `${total}\n` : rows
            + (mode === "always" || (mode === "auto" && auto) ? `${total} total\n` : "");
          const stderr = errors.map(position => `wc: ${source}:${position}: invalid zero-length file name\n`).join("");
          assert.deepEqual([result.exitCode, result.stdout, result.stderr],
            [errors.length ? 1 : 0, stdout, stderr], `${command}: ${JSON.stringify(list)}`);
          assert.equal(bash._companion, null);
        }
      }
    }
    const result = await bash.exec("wc -c", {stdin: "unused stdin"});
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "12\n", ""]);
  } finally { await bash.dispose(); }
});
