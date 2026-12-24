import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

const cases = JSON.parse(readFileSync(new URL("../tests/fixtures/svgo-viewbox.json", import.meta.url), "utf8"));

test("svgo WASM preserves authored coordinate systems and precision", async () => {
  for (const fixture of cases) {
    const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/input.svg": fixture.source } });
    try {
      for (const flags of ["", "--multipass"]) {
        const result = await shell.exec(`svgo -q -p 2 ${flags} -i input.svg -o output.svg`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], fixture.name);
        const output = Buffer.from(await readFuseFile(shell.fs, "/output.svg")).toString();
        assert.equal(output.trim(), fixture.expected, `${fixture.name} ${flags}`);
      }
      assert.equal(Buffer.from(await readFuseFile(shell.fs, "/input.svg")).toString(), fixture.source);
    } finally {
      await shell.dispose();
    }
  }
});
