import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

const input = readFileSync(new URL("../tests/fixtures/qpdf-attachment-base.pdf", import.meta.url));
for (const output of ["out.pdf", "--json"]) {
  test(`qpdf reports an oversized inline image threshold without an internal error: ${output}`, async () => {
    const bash = new RustWasmBash({ cwd: "/", forceNative: true, files: { "/in.pdf": input, "/out.pdf": "KEEP" } });
    try {
      const internalErrors = [];
      const result = await bash.exec(`qpdf in.pdf --externalize-inline-images --ii-min-bytes=9007199254740992 ${output}`,
        { onInternalError: error => internalErrors.push(error) });
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [2, "", "qpdf: invalid inline-image minimum size\n"]);
      assert.deepEqual(internalErrors, []);
      assert.equal(Buffer.from(await readFuseFile(bash.fs, "/out.pdf")).toString(), "KEEP");
      assert.deepEqual(Buffer.from(await readFuseFile(bash.fs, "/in.pdf")), input);
      assert.equal(bash._companion, null);
    } finally { await bash.dispose(); }
  });
}
