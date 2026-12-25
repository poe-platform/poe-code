import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixtures = JSON.parse(readFileSync(new URL("../../safe-bash-command-pdftk/src/fixtures/info-dictionary.json", import.meta.url), "utf8"));

for (const fixture of fixtures.cases) {
  test(`pdftk reports the ${fixture.name} Info dictionary through WASM`, async () => {
    const input = new TextEncoder().encode(fixture.pdf);
    const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
    try {
      for (const operation of ["dump_data", "dump_data_utf8"]) {
        for (const output of ["", " output -", " output /report"]) {
          const result = await shell.exec(`pdftk /in.pdf ${operation}${output}`);
          assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, output === " output /report" ? "" : fixture.reports[operation], fixture.stderr]);
          if (output === " output /report") assert.equal(new TextDecoder().decode(await readFuseFile(shell.fs, "/report")), fixture.reports[operation]);
        }
      }
      assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
    } finally { await shell.dispose(); }
  });
}
