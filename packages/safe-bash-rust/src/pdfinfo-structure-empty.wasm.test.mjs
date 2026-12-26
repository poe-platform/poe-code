import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const fixture = readFileSync(new URL("../../safe-bash-command-pdfinfo/src/fixtures/structure-actual-alt.pdf", import.meta.url));
for (const child of ["1", "2", "/"]) test(`pdfinfo preserves only known empty MCIDs in forced WASM (child=${child})`, async () => {
  // Equal-length edits preserve xref offsets. The literal fixture's Poppler 26.12
  // content rows are "Visible", then ""; Alt header formatting is independent.
  const input = Buffer.from(fixture.toString().replace("/K 1 >>", `/K ${child} >>`));
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input, "/sentinel": "KEEP" } });
  try {
    const expected = 'Document\n  P (block)\n    "Visible"\n  Figure\n' + (child === "1" ? '    ""\n' : "");
    const result = await shell.exec("pdfinfo -struct-text in.pdf", { limits: { maxOutputBytes: expected.length } });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, expected, ""]);
    await assert.rejects(shell.exec("pdfinfo -struct-text in.pdf", { limits: { maxOutputBytes: expected.length - 1 } }),
      { name: "ShellLimitError", limit: "maxOutputBytes" });
    assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(input));
    assert.equal(new TextDecoder().decode(await readFuseFile(shell.fs, "/sentinel")), "KEEP");
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
