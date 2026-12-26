import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

test("Rust pdffonts selects only normal appearance fonts without a companion", async () => {
  const expected = await readFile(new URL("../../safe-bash-command-pdfinfo/src/fixtures/appearances/pdffonts.txt", import.meta.url), "utf8");
  for (const fixture of ["font-annot-states", "font-annot-rollover-down"]) {
    const bytes = await readFile(new URL(`../../safe-bash-command-pdfinfo/src/fixtures/appearances/${fixture}.pdf`, import.meta.url));
    const shell = await createRustWasmBash({ cwd: "/", forceNative: true, files: { "/a.pdf": bytes } });
    try {
      const result = await shell.exec("pdffonts -f 1 -l 1 /a.pdf");
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
      assert.equal(shell._companion, null);
      assert.deepEqual(await readFuseFile(shell.fs, "/a.pdf"), new Uint8Array(bytes));
    } finally {
      await shell.dispose();
    }
  }
});
