import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

for (const runtime of ["TypeScript", "Rust"]) test(`${runtime} yq preserves JSON number spelling through shell execution`, async () => {
  let shell;
  if (runtime === "Rust") shell = new RustWasmBash({cwd: "/", forceNative: true});
  else {
    const { Shell, agentCommands } = await import("@poe-platform/safe-bash");
    shell = new Shell({fs: createMemoryFuseFileSystem()}).use(agentCommands());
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

// Explicit JSON decoding rounds through float64; YAML retains the source spelling.
test("Rust yq decodes JSON numbers only at the input boundary", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [input, expected] of [
      ["[1.20,1e+03,-0.0]", "[1.2,1000,0]"],
      ["1.20", "1.2"], ["1e+03", "1000"], ["-0.0", "0"], ["-0", "0"],
      ['{"nested":[1.20,{"n":1e+03,"z":-0.0}],"s":"1.20"}', '{"nested":[1.2,{"n":1000,"z":0}],"s":"1.20"}'],
      ["[9007199254740993,9223372036854775807,9223372036854774784,-9223372036854775809,18446744073709551615]", "[9007199254740992,9.223372036854776e+18,9223372036854774784,-9223372036854775808,1.8446744073709552e+19]"],
      ["[1e-7,1e-6,1e20,1.234567890123456789,5e-324,-0e3,1e-400]", "[1e-07,1e-06,1e+20,1.2345678901234567,5e-324,0,0]"],
    ]) {
      assert.equal((await shell.exec("cat > /numbers.json", {stdin: input})).exitCode, 0);
      for (const command of ["yq -p=json -ojson -I0 .", "yq -p=j -ojson -I0 .", "yq -ojson -I0 . /numbers.json", "yq -p=json -ojson -I0 '. as $n | [$n] | .[]'"]) {
        const result = await shell.exec(command, {stdin: input});
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${expected}\n`, ""], `${command} on ${input}`);
      }
    }
    const input = "[1.20,1e+03,-0.0,9007199254740993]";
    assert.equal((await shell.exec("cat > /numbers.json", {stdin: input})).exitCode, 0);
    for (const command of ["yq -ojson -I0 .", "yq -p=yaml -ojson -I0 .", "yq -p=yaml -ojson -I0 . /numbers.json"]) {
      const result = await shell.exec(command, {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `${input}\n`, ""], command);
    }
    for (const input of ["1e309", "9".repeat(400)]) {
      const result = await shell.exec("yq -p=json -ojson -I0 .", {stdin: input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "", "Error: bad file '-': invalid JSON input\n"]);
    }
    const tags = await shell.exec("yq -p=json -ojson -I0 '[.[] | tag]'", {stdin: "[1.20,1e+03,-0.0,9223372036854775807,-9223372036854775808]"});
    assert.deepEqual([tags.exitCode, tags.stdout, tags.stderr], [0, '["!!float","!!int","!!int","!!float","!!int"]\n', ""]);
    const jq = await shell.exec("jq -c .", {stdin: "[1.20,1e+03,-0.0,9007199254740993]"});
    assert.deepEqual([jq.exitCode, jq.stdout, jq.stderr], [0, "[1.20,1E+3,-0.0,9007199254740993]\n", ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
