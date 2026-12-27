import assert from "node:assert/strict";
import test from "node:test";
import { Shell } from "../../src/shell/index.js";
import { standardCommands } from "../../src/commands/index.js";
import { chunks, fixture } from "./helpers.js";

for (const [command, expected] of [
  ["tr a-z A-Z", [65, 65, 49, 32, 32, 0, 195, 169, 240, 159, 152, 128, 255, 195, 40, 10]],
  ["tr -d '[:digit:]'", [97, 97, 32, 32, 0, 195, 169, 240, 159, 152, 128, 255, 195, 40, 10]],
  ["tr -s ' '", [97, 97, 49, 32, 0, 195, 169, 240, 159, 152, 128, 255, 195, 40, 10]],
  ["tr -s a-z A-Z", [65, 49, 32, 32, 0, 195, 169, 240, 159, 152, 128, 255, 195, 40, 10]],
  ["tr -ds '[:digit:]' a", [97, 32, 32, 0, 195, 169, 240, 159, 152, 128, 255, 195, 40, 10]],
] as const) {
  test(`${command} preserves UTF-8, invalid bytes and NUL with default Shell inputs`, async t => {
    const row = Buffer.from([97, 97, 49, 32, 32, 0, 195, 169, 240, 159, 152, 128, 255, 195, 40, 10]);
    const input = Buffer.concat(Array.from({ length: 4097 }, () => row));
    const output = Buffer.concat(Array.from({ length: 4097 }, () => Buffer.from(expected)));
    const fs = await fixture({ data: input });
    const shell = new Shell({ fs, cwd: "/work" }).use(standardCommands());
    t.after(() => shell.dispose());
    for (const source of [command, `${command} < data`, `cat data | ${command}`]) {
      const retained: Uint8Array[] = [];
      const result = await shell.exec(source, {
        ...(source === command ? { stdin: chunks(input, 257) } : {}),
        stdout: { async write(bytes) { retained.push(bytes); } },
      });
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      assert.deepEqual(Buffer.concat(retained), output);
      await shell.exec("printf later | tr a-z A-Z");
      assert.deepEqual(Buffer.concat(retained), output);
    }
  });
}

test("tr deletion and squeezing span removed bytes and empty chunks", async t => {
  const shell = new Shell({ fs: await fixture() }).use(standardCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("tr -ds x a", {
    stdin: (async function* () {
      for (const part of ["aa", "", "xxx", "a", "", "xb", "aa"]) yield Buffer.from(part);
    })(),
  });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "aba");
});
