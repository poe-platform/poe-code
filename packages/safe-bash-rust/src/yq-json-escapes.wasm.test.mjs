import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq uses native JSON string escaping in every output route`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [value, escaped] of [
      ["a\u2028b", "a\\u2028b"], ["a\u2029b", "a\\u2029b"], ["a\x7fb", "a\x7fb"],
      ["a\bb", "a\\bb"], ["a\fb", "a\\fb"], ["<λ&😀>", "<λ&😀>"],
    ]) {
      const input = JSON.stringify({a: value, [value]: [value]});
      const scalar = `"${escaped}"`;
      const compact = `{"a":${scalar},${scalar}:[${scalar}]}\n`;
      const indented = `{\n  "a": ${scalar},\n  ${scalar}: [\n    ${scalar}\n  ]\n}\n`;
      for (const [command, expected] of [
        ["yq -ojson .a", `${scalar}\n`],
        ["yq -ojson -0 .a", `${scalar}\0`],
        ["yq --output-format=json -I0 .", compact],
        ["yq -ojson -I0 -r .", compact],
        ["yq -ojson .", indented],
        ["yq -ojson -r .a", `${value}\n`],
        ["yq .a", `${value}\n`],
      ]) {
        const result = await shell.exec(command, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], command);
      }
      await shell.exec('cat > /doc.json', {stdin: input});
      assert.equal((await shell.exec('yq .a /doc.json')).stdout, `${scalar}\n`);
      const split = await shell.exec(`yq -ojson -s '"part"' .a /doc.json; cat /part.json`);
      assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, `${scalar}\n`, ""]);
      const saved = await shell.exec('yq -ojson -i .a /doc.json; cat /doc.json');
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, `${scalar}\n`, ""]);
    }
    const jq = await shell.exec('jq .', {stdin: '"a\u2028b"'});
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, '"a\u2028b"\n', ""]);
    const jqDel = await shell.exec('jq .', {stdin: '"a\x7fb"'});
    assert.deepEqual([jqDel.exitCode, jqDel.stdout, jqDel.stderr], [0, '"a\\u007fb"\n', ""]);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
