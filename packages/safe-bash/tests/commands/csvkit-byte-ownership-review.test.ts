import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from "node:test";
import assert from "node:assert/strict";
import { utf8Codec } from "safe-bash-command-csvkit";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { csvkitCommands } from "../../src/commands/csvkit/index.js";

const bindings = {
  codecs: [utf8Codec],
  locale: { profile: "C", timezone: "UTC", formatNumber: () => { throw new Error("unqualified locale"); } },
  clock: { now: () => 0 },
  terminal: { stdinIsTTY: false, stdoutIsTTY: false, stderrIsTTY: false, columns: 80, lines: 24 }
};

for (const [command, input, output] of [
  ["csvcut /owned.csv", "a,b\n😀,é\n", "a,b\n😀,é\n"],
  ["csvjson -I -y 0 /owned.csv", "a,b\n😀,é\n", '[{"a": "😀", "b": "é"}]'],
  ["in2csv -f json /owned.csv", '[{"a":"😀","b":"é"}]', "a,b\n😀,é\n"]
] as const) test(`${command} owns retained bytes from reused Buffer views through producer finalization`, async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode(input);
  const storage = Buffer.alloc(3, 0xa5);
  const view = storage.subarray(1, 2);
  let finalized = 0;
  await writeFuseFile(fs, "/owned.csv", original);
  const core = fs;
  const native = {
    ...core,
    async read(_ino: unknown, _handle: unknown, offset: bigint) {
      if (offset >= BigInt(original.length)) return new Uint8Array();
      view[0] = original[Number(offset)]!;
      return view;
    },
    async release(...args: Parameters<typeof core.release>) {
      storage.fill(0); finalized++;
      await core.release(...args);
    }
  };
  const shell = new Shell({ fs: native }).use(csvkitCommands(bindings));
  try {
    const result = await shell.exec(command, {
      stdin: { async *[Symbol.asyncIterator]() { assert.fail("named input must not acquire stdin"); yield new Uint8Array(); } }
    });
    assert.deepEqual({ stdout: result.stdout, stderr: result.stderr, status: result.exitCode }, { stdout: output, stderr: "", status: 0 });
    assert.equal(finalized, 1);
    assert.deepEqual(storage, Buffer.alloc(3));
  } finally { await shell.dispose(); }
  assert.equal(finalized, 1);
});
