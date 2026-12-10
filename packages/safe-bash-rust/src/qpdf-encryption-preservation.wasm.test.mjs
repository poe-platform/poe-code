import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

const { preservation } = JSON.parse(readFileSync(new URL("../tests/fixtures/encryption-inspection.json", import.meta.url), "utf8"));

// Verified against qpdf 12.4.2 for each independent encrypted input fixture.
for (const [revision, fixture] of Object.entries(preservation)) {
  for (const [flags, encrypted] of [
    ["--qdf", false],
    ["--qdf --normalize-content=n", false],
    ["--normalize-content=y", false],
    ["--stream-data=uncompress", true],
    ["--linearize", true],
  ]) {
    test(`qpdf ${revision} encryption and content survive ${flags}`, async () => {
      const bytes = Buffer.from(fixture.pdf, "base64");
      const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": bytes } });
      try {
        const result = await shell.exec(`qpdf in.pdf --password=owner ${flags} out.pdf`);
        assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
        const output = await readFuseFile(shell.fs, "/out.pdf");
        const pdf = PdfDocument.load(output, { password: "reader" });
        assert.deepEqual({
          title: pdf.getMetadata().title,
          text: pdf.extractText(),
          pages: pdf.getPages().length,
          encrypted: !!pdf.cos.encryption,
        }, { ...fixture.results[""], encrypted });
        if (encrypted) assert.throws(() => PdfDocument.load(output, { password: "wrong" }), /Invalid PDF password/);
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), new Uint8Array(bytes));
      } finally {
        await shell.dispose();
      }
    });
  }
}
