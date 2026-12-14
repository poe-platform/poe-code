import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash } from "./index.js";

function pdf(content) {
  const form = "BT /F1 12 Tf 0 0 Td /Span /Replacement BDC (AB) Tj EMC ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> /Properties << /Replacement << /ActualText <FEFF03A94E2D> >> >> /XObject << /Fm 6 0 R >> >> >>",
    `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Type /XObject /Subtype /Form /BBox [0 0 180 30] /Resources << /Font << /F1 5 0 R >> /Properties << /Replacement << /ActualText (FORM) >> >> >> /Length ${form.length} >>\nstream\n${form}\nendstream`,
  ];
  let output = "%PDF-1.4\n";
  const offsets = [0];
  for (const [i, object] of objects.entries()) {
    offsets.push(output.length);
    output += `${i + 1} 0 obj\n${object}\nendobj\n`;
  }
  const xref = output.length;
  output += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) output += `${String(offset).padStart(10, "0")} 00000 n \n`;
  output += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(output);
}

test("Rust pdftotext preserves marked-content replacements in all output modes", async () => {
  const content = [
    "BT /F1 12 Tf 10 180 Td (Before) Tj",
    "0 -20 Td /Span << /ActualText (ONE) >> BDC (AA) Tj (BB) Tj EMC",
    "0 -20 Td /Span << /ActualText (ONE) >> BDC (CC) Tj EMC",
    "0 -20 Td /Span /Replacement BDC (DD) Tj EMC ET",
    "q 1 0 0 1 10 100 cm /Fm Do Q q 1 0 0 1 10 80 cm /Fm Do Q",
    "BT /F1 12 Tf 10 60 Td /Span /Replacement BDC (EE) Tj EMC",
    "0 -20 Td /Span << /ActualText () >> BDC (hidden) Tj EMC (After) Tj ET",
  ].join("\n");
  const shell = await createRustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": pdf(content) } });
  try {
    for (const mode of ["", "-raw", "-layout", "-bbox", "-bbox-layout", "-tsv"]) {
      const result = await shell.exec(`pdftotext ${mode} /in.pdf -`, { signal: new AbortController().signal });
      assert.equal(result.exitCode, 0, result.stderr);
      for (const word of ["ONE", "Ω中", "FORM"]) assert.equal(result.stdout.split(word).length - 1, 2, `${mode}: ${result.stdout}`);
      for (const word of ["Before", "After"]) assert.ok(result.stdout.includes(word), mode);
      for (const word of ["AA", "BB", "CC", "DD", "EE", "hidden"]) assert.ok(!result.stdout.includes(word), mode);
    }
    assert.equal(shell._companion, null);
  } finally { await shell.dispose(); }
});
