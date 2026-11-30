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
