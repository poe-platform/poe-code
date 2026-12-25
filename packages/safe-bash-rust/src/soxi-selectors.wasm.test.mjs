import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

const fixture = JSON.parse(readFileSync(new URL("../tests/fixtures/soxi-selectors.json", import.meta.url), "utf8"));
const input = Buffer.from(fixture.input, "base64");

for (const c of fixture.cases) {
  test(`soxi selectors match recorded native SoX through Rust-WASM: ${c.options}`, async () => {
    assert.equal(createHash("sha256").update(input).digest("hex"), fixture.sha256);
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
    try {
      for (const command of [`soxi ${c.options} in.wav`, `soxi ${c.options} - < in.wav`, `sox --i ${c.options} in.wav`]) {
        const result = await shell.exec(command);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [c.exitCode, c.stdout, c.stderr], command);
      }
      assert.equal(shell._companion, null);
    } finally {
      await shell.dispose();
    }
  });
}

test("soxi keeps only the last selector and rejects unknown options", async () => {
  const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/in.wav": input } });
  try {
    for (const [options, stdout] of [
      ["-sr", "8000\n"], ["-s -r", "8000\n"], ["-rr", "8000\n"],
      ["-r -r", "8000\n"], ["-rs -cb", "16\n"], ["-rs -a", ""], ["-ar", "8000\n"],
    ]) {
      const result = await shell.exec(`soxi ${options} in.wav`);
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, stdout, ""], options);
    }
    const multiple = await shell.exec("soxi -rs in.wav in.wav");
    assert.deepEqual([multiple.exitCode, multiple.stdout, multiple.stderr], [0, "128\n128\n", ""]);
    for (const options of ["-x", "-rx", "-xr", "-r -x", "-x -r", "--rate", "-ré"]) {
      const result = await shell.exec(`soxi ${options} in.wav`);
      assert.equal(result.exitCode, 1, options);
      assert.equal(result.stdout, "", options);
      assert.match(result.stderr, /^soxi: Unsupported info option /, options);
    }
    assert.equal(shell._companion, null);
  } finally {
    await shell.dispose();
  }
});
