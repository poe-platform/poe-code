import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq unwraps YAML scalars by default and honors output flags`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
  }
  try {
    for (const [command, input, expected] of [
      ['yq .a', 'a: "true"\n', 'true\n'],
      ['yq .a', 'a: "#invoice"\n', '#invoice\n'],
      ['yq .a', 'a: "a\\nb"\n', 'a\nb\n'],
      ['yq .', 'a: "true"\n', 'a: "true"\n'],
      ['yq --unwrapScalar=false .a', 'a: "true"\n', '"true"\n'],
      ['yq -r=false .a', 'a: "true"\n', '"true"\n'],
      ['yq -ojson .a', 'a: "true"\n', '"true"\n'],
      ['yq -ojson -r .a', 'a: "true"\n', 'true\n'],
      ['yq --unwrapScalar=false -r .a', 'a: "true"\n', 'true\n'],
      ['yq -r --unwrapScalar=false .a', 'a: "true"\n', '"true"\n'],
      ["yq eval-all '.a | type'", 'a: 1\n---\na: 2\n', '!!int\n---\n!!int\n'],
      ['yq -0 .a', 'a: "true"\n', 'true\0'],
      ['yq -0 -ojson .a', 'a: "a\\0b"\n', '"a\\u0000b"\0'],
    ]) {
      const result = await shell.exec(command, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], command);
    }
    for (const command of ['yq -0 .a', 'yq -0 -r .a', 'yq -0 -ojson -r .a']) {
      const result = await shell.exec(command, {stdin: 'a: "a\\0b"\n'});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: can't serialise value because it contains NUL char and you are using NUL separated output\n"]);
    }
    const partial = await shell.exec("yq -0 '.[]'", {stdin: '- ok\n- "a\\0b"\n- after\n'});
    assert.deepEqual([partial.exitCode, partial.stdout, partial.stderr], [1, "ok\0", "Error: can't serialise value because it contains NUL char and you are using NUL separated output\n"]);
    assert.equal((await shell.exec(`printf '%s' '{"a":"true"}' > /doc.json; yq .a /doc.json`)).stdout, '"true"\n');
    assert.equal((await shell.exec('yq -oyaml .a /doc.json')).stdout, 'true\n');
    for (const [flags, expected] of [["", "true\n"], ["--unwrapScalar=false", '"true"\n']]) {
      await shell.exec(`printf '%s\\n' 'a: "true"' > /doc.yml`);
      const split = await shell.exec(`yq ${flags} -s '"piece"' .a /doc.yml; cat /piece.yml`);
      assert.deepEqual([split.exitCode, split.stdout, split.stderr], [0, expected, ""]);
      const inplace = await shell.exec(`yq ${flags} -i .a /doc.yml; cat /doc.yml`);
      assert.deepEqual([inplace.exitCode, inplace.stdout, inplace.stderr], [0, expected, ""]);
    }
    const source = '- ok\n- "a\\0b"\n- after\n';
    await shell.exec(`cat > /doc.yml`, {stdin: source});
    const failure = await shell.exec("yq -i -0 '.[]' /doc.yml");
    assert.deepEqual([failure.exitCode, failure.stdout, failure.stderr], [1, "", "Error: can't serialise value because it contains NUL char and you are using NUL separated output\n"]);
    assert.equal((await shell.exec('cat /doc.yml')).stdout, source);
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
