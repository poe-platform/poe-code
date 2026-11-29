import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves JSON number spelling through shell execution`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const {Shell, agentCommands, createMemoryFileSystem} = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFileSystem()}).use(agentCommands());
  }
  try {
    for (const [script, expected] of [
      ["yq -n -ojson -I0 '[1.20,1e+03,-0.0,9223372036854775807]'", "[1.20,1e+03,-0.0,9223372036854775807]\n"],
      ["yq -n -ojson '1e+03'", "1e+03\n"],
      ["yq -n -ojson -I0 '{\"value\": 1e+03}'", '{"value":1e+03}\n'],
      ["yq -n -ojson -I0 '{\"value\": -1.20, \"zero\": -0.0}'", '{"value":-1.20,"zero":-0.0}\n'],
      ["printf 'a: 1.20\\nb: 1e+03\\nc: -0.0\\n' | yq -ojson -I0 .", '{"a":1.20,"b":1e+03,"c":-0.0}\n'],
      ["printf 'a: 1.20\\n' | yq -ojson .a", "1.20\n"],
      ["printf 'a: 1e+03\\n' | yq -ojson .a", "1e+03\n"],
      ["printf '[1.20,1e+03,-0.0]' | yq -ojson -I0 .", "[1.20,1e+03,-0.0]\n"],
      ["printf 'a: 1.20\\n---\\na: 1e+03\\n' | yq ea -ojson -I0 '[.a]'", "[1.20,1e+03]\n"],
      ["printf 'a: 1.20\\n' | yq -ojson -I0 '.a = 1e+03'", '{"a":1e+03}\n'],
      ["printf '!!float \"1e+03\"\\n' | yq -ojson .", "1e+03\n"],
      ["yq -n -ojson '1.20 + 0'", "1.2\n"],
    ]) {
      const result = await shell.exec(script);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], script);
    }
    for (const format of ["-p=json", "-p=j"]) {
      for (const input of ["0x10", "[0x10]", '{"v":0X10}']) {
        const result = await shell.exec(`yq ${format} -ojson -I0 .`, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: bad file '-': invalid JSON input\n"], input);
      }
      const quoted = await shell.exec(`yq ${format} -ojson -I0 .`, {stdin: '["0x10"]'});
      assert.deepEqual([quoted.exitCode, quoted.stdout, quoted.stderr], [0, '["0x10"]\n', ""]);
    }
    assert.equal((await shell.exec("printf '[0x10]' > /invalid.json")).exitCode, 0);
    const edit = await shell.exec("yq -i . /invalid.json");
    assert.deepEqual([edit.exitCode, edit.stdout, edit.stderr], [1, "", "Error: bad file '/invalid.json': invalid JSON input\n"]);
    assert.equal((await shell.exec("cat /invalid.json")).stdout, "[0x10]");
    if (runtime === "Rust") assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
