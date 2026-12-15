import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

// The same recorded QPDF 12.4.3 cases are exercised by native and TypeScript tests.
const cases = JSON.parse(readFileSync(new URL("../../safe-bash-command-qpdf/src/fixtures/rotation-inheritance.json", import.meta.url), "utf8"));

test("qpdf WASM relative rotation inherits integer tokens and preserves content", async () => {
  for (const fixture of cases) {
    const bodies = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      `<< /Type /Pages /Count 1 /Kids [3 0 R] /Rotate ${fixture.parent} /MediaBox [0 0 30 40] /Resources << >> ${(fixture.cycle || fixture.ancestor) ? "/Parent 7 0 R" : ""} >>`,
      `<< /Type /Page /Parent ${fixture.pageParent ?? "2 0 R"} /Contents 4 0 R /CropBox [1 2 28 37] ${fixture.leaf ? `/Rotate ${fixture.leaf}` : ""} >>`,
      "<< /Length 4 >>\nstream\nq Q\n\nendstream", "90", "90.0", `<< /Parent 2 0 R /Rotate ${fixture.ancestor ?? "null"} >>`
    ];
    let pdf = "%PDF-1.7\n";
    const offsets = [0];
    for (const [i, body] of bodies.entries()) { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${body}\nendobj\n`; }
    const xref = pdf.length;
    pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n` + offsets.slice(1).map(n => `${String(n).padStart(10, "0")} 00000 n \n`).join("");
    pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
    const input = Buffer.from(pdf);

    const shell = new RustWasmBash({ forceNative: true, cwd: "/", files: { "/in.pdf": input } });
    try {
      const modes = ["p90-v90.5-+90", "p0-v90.0-+90"].includes(fixture.name)
        ? ["", "--split-pages", "--flatten-rotation", "--overlay in.pdf --"] : [""];
      for (const mode of modes) {
        const result = await shell.exec(`qpdf in.pdf --rotate=${fixture.delta} ${mode} out.pdf`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""], `${fixture.name} ${mode}`);
        const path = mode === "--split-pages" ? "/out-1.pdf" : "/out.pdf";
        const page = PdfDocument.load(await readFuseFile(shell.fs, path)).getPage(0);
        assert.equal(page.getRotation(), mode === "--flatten-rotation" ? 0 : fixture.expected, `${fixture.name} ${mode}`);
        if (mode === "--flatten-rotation") {
          assert.deepEqual(page.getMediaBox(), fixture.expected === 90 ? [0, 0, 40, 30] : [0, 0, 30, 40]);
        } else {
          assert.deepEqual(page.getMediaBox(), [0, 0, 30, 40]);
          assert.deepEqual(page.getCropBox(), [1, 2, 28, 37]);
          if (!mode.startsWith("--overlay")) assert.equal(Buffer.from(page.getRawContentStream()).toString(), "q Q\n");
        }
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/in.pdf")), input);
      }
    } finally { await shell.dispose(); }
  }
});
