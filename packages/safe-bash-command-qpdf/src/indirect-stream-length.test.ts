import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { runQpdfCli, runQpdfCliSync } from "./index.js";

function fixture(reverse: boolean, collision: "none" | "suffix" | "stream" | "whitespace", damaged: boolean): Uint8Array {
  const payload = "q\nQ\n";
  const decoy = "17 0 obj\n999\nendobj\n22 0 obj\n999\nendobj\n";
  const objects: [number, string][] = [
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Count 1 /Kids [3 0 R] >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << >> /Contents [16 0 R 21 0 R] >>"],
    ...(collision === "suffix" ? [[117, "<< >>"], [122, "<< >>"]] as [number, string][] : []),
    ...(collision === "stream" ? [[4, `<< /Length ${decoy.length} >>\nstream\n${decoy}endstream`]] as [number, string][] : []),
    [16, `<< /Length 17 0 R >>\nstream\n${payload}endstream`],
    [21, `<< /Length 22 0 R >>\nstream\n${payload}endstream`],
    [17, String(damaged ? 999999 : payload.length)],
    [22, String(payload.length)],
  ];
  if (reverse) objects.reverse();
  let pdf = "%PDF-1.7\n";
  const offsets = new Map<number, number>();
  for (const [number, body] of objects) {
    offsets.set(number, pdf.length);
    const space = collision === "whitespace" ? "\t" : " ";
    pdf += `${number}${space}0${space}obj\n${body}\nendobj\n`;
  }
  const startxref = pdf.length;
  pdf += "xref\n0 1\n0000000000 65535 f \n";
  for (const [number, offset] of [...offsets].sort(([a], [b]) => a - b)) {
    pdf += `${number} 1\n${String(offset).padStart(10, "0")} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${Math.max(...offsets.keys()) + 1} /Root 1 0 R >>\nstartxref\n${startxref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

for (const run of [runQpdfCli, runQpdfCliSync]) {
  for (const reverse of [false, true]) for (const collision of ["none", "suffix", "stream", "whitespace"] as const) for (const damaged of [false, true]) for (const check of [false, true]) {
    it(`${run.name}: indirect lengths reverse=${reverse}, collision=${collision}, damaged=${damaged}, check=${check}`, async () => {
      const input = fixture(reverse, collision, damaged), original = input.slice();
      const files = new Map([["in.pdf", input]]);
      const result = await run(check ? ["--check", "in.pdf"] : ["in.pdf", "out.pdf"], files);
      assert.equal(result.exitCode, damaged ? 3 : 0, result.stderr);
      if (damaged) assert.match(result.stderr, /Recovered stream length/);
      else assert.equal(result.stderr, "");
      assert.deepEqual(input, original);
      if (!check) {
        const doc = PdfDocument.load(files.get("out.pdf")!);
        assert.equal(doc.pageCount, 1);
        const checked = await run(["--check", "out.pdf"], files);
        assert.equal(checked.exitCode, 0, checked.stderr);
      }
    });
  }
}
