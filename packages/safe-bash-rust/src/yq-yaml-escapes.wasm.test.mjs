import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves YAML escaped values and keys`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    // Byte expectations checked against Mike yq 4.54.3.
    for (const [code, escaped] of [
      [0, "\\0"], [1, "\\x01"], [7, "\\a"], [8, "\\b"], [9, "\\t"],
      [10, "\\n"], [11, "\\v"], [12, "\\f"], [13, "\\r"], [27, "\\e"],
      [31, "\\x1F"], [127, "\\x7F"], [128, "\\x80"], [133, "\\N"],
      [159, "\\x9F"], [0x2028, "\\L"], [0x2029, "\\P"], [0xfeff, "\\uFEFF"],
      [0xfffe, "\\uFFFE"], [0xffff, "\\uFFFF"], [0x1f600, "\\U0001F600"],
      [0x10ffff, "\\U0010FFFF"],
    ]) {
      const value = `a${String.fromCodePoint(code)}b`;
      const scalar = `"a\\U${code.toString(16).padStart(8, "0")}b"`;
      const quoted = `"a${escaped}b"`;
      for (const [command, input, expected] of [
        ['yq --unwrapScalar=false .a', `a: ${scalar}\n`, `${quoted}\n`],
        ['yq --unwrapScalar=false -0 .a', `a: ${scalar}\n`, `${quoted}\0`],
        ['yq .a', `a: ${scalar}\n`, `${value}\n`],
        ['yq .', `a: ${scalar}\n${scalar}: 1\n`, `a: ${quoted}\n${[10, 13, 133, 0x2028, 0x2029].includes(code) ? `? ${quoted}\n: 1` : `${quoted}: 1`}\n`],
        ['yq .', `a:\n  - ${scalar}\n`, `a:\n  - ${quoted}\n`],
      ]) {
        const result = await shell.exec(command, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], `U+${code.toString(16)} ${command}`);
      }
      const json = await shell.exec('yq -ojson .a', {stdin: `a: ${scalar}\n`});
      assert.equal(json.exitCode, 0, json.stderr);
      assert.equal(JSON.parse(json.stdout), value);
    }
    await shell.exec('cat > /doc.yml', {stdin: 'a: "a\\Nb"\n'});
    const saved = await shell.exec('yq -i . /doc.yml; cat /doc.yml');
    assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, 'a: "a\\Nb"\n', ""]);
    assert.equal((await shell.exec('yq .a /doc.yml')).stdout, 'a\x85b\n');
    const split = await shell.exec(`yq --unwrapScalar=false -s '"part"' .a /doc.yml; cat /part.yml`);
    assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, '"a\\Nb"\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
