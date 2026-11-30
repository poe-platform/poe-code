import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-slice-assignment.json", import.meta.url), "utf8"));

test("native WASM yq keeps slice assignments detached, including saved output", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const result = await shell.exec(`yq '${item.expression}'`, {stdin: item.input});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, item.stdout, ""], item.expression);
      const created = await shell.exec("cat > /data.yaml", {stdin: item.input});
      assert.equal(created.exitCode, 0);
      const saved = await shell.exec(`yq -i '${item.expression}' /data.yaml`);
      assert.deepEqual([saved.exitCode, saved.stdout, saved.stderr], [0, "", ""], item.expression);
      assert.equal((await shell.exec("cat /data.yaml")).stdout, item.stdout, item.expression);
    }
    for (const [expression, expected] of [
      [".[0:2] = [9]", "[9,3]\n"],
      [".[0:2] |= [9]", "[9,3]\n"],
      [".[0:2][] = 9", "[9,9,3]\n"],
      [".[0:2][0:1] = [9]", "[9,2,3]\n"],
      [".[0:0] = [9]", "[9,1,2,3]\n"],
    ]) {
      const result = await shell.exec(`jq -c '${expression}'`, {stdin: "[1,2,3]"});
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""], expression);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
