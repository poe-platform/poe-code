import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";

test("native WASM yq compares scalar spellings without changing jq or JSON", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const [command, stdin, stdout] of [
      [`yq -n 'true == "true"'`, "", "true\n"],
      [`yq -n '7 == "7"'`, "", "true\n"],
      [`yq '.a == .b'`, "a: 0x10\nb: 16\n", "false\n"],
      [`yq '.a as $v | $v == "0x10"'`, "a: 0x10\n", "true\n"],
      [`yq '.a == "007"'`, "a: 007\n", "true\n"],
      [`yq '.a == "1.00"'`, "a: 1.00\n", "true\n"],
      [`yq '.a == "7"'`, 'a: !!int "7"\n', "true\n"],
      [`yq '.a == "t*"'`, "a: true\n", "true\n"],
      [`yq -n 'null == "null"'`, "", "false\n"],
      [`yq -n '"null" == null'`, "", "true\n"],
      [`yq -n '7 != "7"'`, "", "false\n"],
      [`yq '.b == .b'`, "a: &v 7\nb: *v\n", "false\n"],
      [`yq -n '[7] == [7]'`, "", "false\n"],
      [`jq -n '7 == "7"'`, "", "false\n"],
      [`jq -n '[7] == [7]'`, "", "true\n"],
      [`yq -o=json -I=0 '.'`, "a: 0x10\n", '{"a":16}\n'],
    ]) {
      const result = await shell.exec(command, {stdin});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], command);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});

import {readFile} from "node:fs/promises";

// Expected scalar comparisons were recorded with Mike yq 4.54.3.
const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-scalar-equality.json", import.meta.url), "utf8"));

test("Rust yq compares scalar spellings through selections and variables", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], `${args} on ${item.input}`);
    }
    for (const [expression, stdout] of [
      ['true == "true"', "false\n"],
      ['7 == "7"', "false\n"],
      ['1.00 == 1', "true\n"],
      ['[7] == [7]', "true\n"],
    ]) {
      const result = await shell.exec(`jq -n '${expression}'`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""]);
    }
    const json = await shell.exec("yq -o=json -I=0 '.'", {stdin: 'a: 0x10\nb: 007\nc: true\nd: 1.00\n'});
    assert.deepEqual([json.exitCode, json.stdout, json.stderr], [0, '{"a":16,"b":7,"c":true,"d":1.00}\n', ""]);
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
