import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { RustWasmBash } from "./index.js";

const cases = JSON.parse(await readFile(new URL("../tests/fixtures/yq-custom-tags.json", import.meta.url), "utf8"));

test("Rust yq preserves custom tags through selection and updates", async () => {
  const shell = new RustWasmBash({ cwd: "/", forceNative: true });
  try {
    for (const item of cases) {
      const args = item.args.map(arg => `'${arg.replaceAll("'", "'\\''")}'`).join(" ");
      const result = await shell.exec(`yq ${args}`, { stdin: item.input });
      assert.deepEqual(
        [result.exitCode, result.stdout, result.stderr],
        [0, item.stdout, ""],
        `${item.args.join(" ")} on ${item.input}`,
      );
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
