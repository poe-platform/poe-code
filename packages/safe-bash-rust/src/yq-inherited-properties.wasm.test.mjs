import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import test from "node:test";
import {RustWasmBash} from "./index.js";

const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-inherited-properties.json", import.meta.url), "utf8"));
test("native Rust yq resolves inherited properties without losing source identity", async () => {
  const shell = new RustWasmBash({cwd: "/", forceNative: true});
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, {stdin: item.input});
      assert.equal(result.exitCode, 0, item.name);
      assert.equal(result.stdout, item.stdout, item.name);
      assert.equal(result.stderr.split("--yaml-fix-merge-anchor-to-spec is false").length - 1, Number(item.warning), item.name);
      if (!item.warning) assert.equal(result.stderr, "", item.name);
    }
    assert.equal(shell._companion, null);
  } finally {await shell.dispose();}
});
