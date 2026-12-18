import assert from "node:assert/strict";
import { test } from "node:test";
import { basicCommands } from "../../src/commands/basic.js";
import { CommandRegistry } from "../../src/contracts/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";

for (const [locale, value, expression, expected] of [
  ["C.UTF-8", "A\\xffB", "${v:1:1}", "ff"],
  ["C", "A\\xffB", "${v:1:1}", "ff"],
  ["C.UTF-8", "é🙂B", "${v:1:1}", "f09f9982"],
  ["C", "é🙂B", "${v:1:1}", "a9"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:2:1}", "f09f9982"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:1:3}", "fff09f998242"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v: -2:1}", "e2"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:1:-1}", "fff09f99824280e2"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:4}", "80e282"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:6:99}", "82"],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:7}", ""],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:8}", ""],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v: -8}", ""],
  ["C.UTF-8", "é\\xff🙂B\\x80\\xe2\\x82", "${v:1:0}", ""],
  ["C.UTF-8", "\\xe0\\x80\\x80X\\xed\\xa0\\x80", "${v:1:5}", "808058eda0"],
] as const) {
  test(`substring preserves source bytes: ${locale}, ${value}, ${expression}`, async context => {
    const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(basicCommands()), env: { LC_ALL: "C" } });
    context.after(() => shell.dispose());
    const result = await shell.exec(`LC_ALL=${locale}; v=$'${value}'; printf '%s' "${expression}"`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), expected);
  });
}

test("UTF-8 character slices reassemble malformed input without changing bytes", async context => {
  const shell = new Shell({ fs: createMemoryFuseFileSystem(), commands: new CommandRegistry(basicCommands()), env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const result = await shell.exec("v=$'é\\xff🙂B\\x80\\xe2\\x82'; printf '%s' \"${v:0:1}\" \"${v:1:1}\" \"${v:2:1}\" \"${v:3:1}\" \"${v:4:1}\" \"${v:5:1}\" \"${v:6:1}\"");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(Buffer.from(result.stdoutBytes).toString("hex"), "c3a9fff09f99824280e282");
});
