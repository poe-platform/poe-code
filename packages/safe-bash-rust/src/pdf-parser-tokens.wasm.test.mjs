import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createRustWasmBash } from "./index.js";

test("Wasm qpdf honors configured PDF parser tokens before publishing output", async () => {
  let pdf = "%PDF-1.4\n";
  const offsets = [];
  for (const body of [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Resources <<>> >>",
  ]) {
    offsets.push(pdf.length);
    pdf += `${offsets.length} 0 obj\n${body}\nendobj\n`;
  }
  const xref = pdf.length;
  pdf += "xref\n0 4\n0000000000 65535 f \n";
  for (const offset of offsets) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer << /Size 4 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const input = new TextEncoder().encode(pdf), keep = new TextEncoder().encode("KEEP");
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
  try {
    for (const operation of ["out.pdf", "--pages . 1 -- out.pdf"]) {
      for (const maxPdfParserTokens of [0, 1, 4096]) {
        await writeFuseFile(shell.fs, "/out.pdf", keep);
        const result = await shell.exec(`qpdf in.pdf ${operation}`, { limits: { maxPdfParserTokens } });
        assert.equal(shell._companion, null);
        if (maxPdfParserTokens === 4096) {
          assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
          assert.notDeepEqual(await readFuseFile(shell.fs, "/out.pdf"), keep);
        } else {
          assert.equal(result.exitCode, 2);
          assert.match(result.stderr, /PDF parser token limit exceeded/);
          assert.equal(result.stdout, "");
          assert.deepEqual(await readFuseFile(shell.fs, "/out.pdf"), keep);
        }
        assert.deepEqual(await readFuseFile(shell.fs, "/in.pdf"), input);
      }
    }
  } finally { await shell.dispose(); }
});
