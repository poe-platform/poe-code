import { findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument, decodePdfString, dictGet } from "../packages/pdf-ast/src/index.js";

// Exercise the current producer without advancing QPDF's published dependency pin.
const dependency = findPackageJSON("@poe-code/pdf-ast", new URL("../packages/safe-bash-command-qpdf/src/index.ts", import.meta.url))!;
vi.doMock(join(dirname(dependency), "dist/index.js"), () => import("../packages/pdf-ast/src/index.js"));
const { createQpdfCommand, runQpdfCli } = await import("../packages/safe-bash-command-qpdf/src/index.js");

function input(direct: boolean): Uint8Array {
  const info = "<< /Title (Invoice 927) /Author (Example Company) /Producer (Legacy Writer) /InvoiceId (INV-927) /Custom << /Count 927 /Approved true /Tags [(one) 6 0 R] >> >>";
  const contents = "0 0 1 rg 10 10 40 30 re f\n";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 64 64] /Resources << >> /Contents 4 0 R >>",
    `<< /Length ${contents.length} >>\nstream\n${contents}endstream`,
    direct ? "null" : info,
    "(two)",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = [0];
  for (const [index, body] of objects.entries()) { offsets.push(pdf.length); pdf += `${index + 1} 0 obj\n${body}\nendobj\n`; }
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, "0")} 00000 n \n`;
  pdf += `trailer\n<< /Size ${offsets.length} /Root 1 0 R /Info ${direct ? info : "5 0 R"} >>\nstartxref\n${xref}\n%%EOF\n`;
  return new TextEncoder().encode(pdf);
}

for (const retained of [false, true]) for (const direct of [false, true]) for (const mode of ["rewrite", "save", "selection", "remove", "remove-save"]) {
  it(`preserves complete ${direct ? "direct" : "indirect"} Info during ${mode} (${retained ? "retained" : "buffered"})`, async () => {
    const remove = mode.startsWith("remove"), bytes = input(direct);
    const args = ["input.pdf", ...(mode.endsWith("save") ? ["--remove-unreferenced-resources=no"] : []),
      ...(remove ? ["--remove-info"] : []), ...(mode === "selection" ? ["--pages", ".", "1", "--"] : []), "output.pdf"];
    let output: Uint8Array;
    if (retained) {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.pdf", bytes);
        const result = await createQpdfCommand().execute({ command: "qpdf", args, cwd: "/", env: { TMPDIR: "/" }, fs,
          signal: new AbortController().signal, stdin: (async function* (): AsyncGenerator<Uint8Array> {})(),
          stdout: { async write() { throw new Error("Unexpected stdout"); } },
          stderr: { async write(bytes) { throw new Error(new TextDecoder().decode(bytes)); } },
        });
        expect(result.exitCode).toBe(0); output = await readFuseFile(fs, "/output.pdf");
      } finally { await fs.destroy(); }
    } else {
      const files = new Map([["input.pdf", bytes]]), result = await runQpdfCli(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" }); output = files.get("output.pdf")!;
    }
    const document = PdfDocument.load(output), info = document.cos.resolveDict(document.cos.infoRef);
    expect(document.getPageCount()).toBe(1);
    expect(document.getPage(0).renderToBitmap({ dpi: 72 })).toEqual(PdfDocument.load(bytes).getPage(0).renderToBitmap({ dpi: 72 }));
    if (remove) { expect(info).toBeUndefined(); return; }
    expect(info).toBeDefined();
    for (const [key, value] of Object.entries({ Title: "Invoice 927", Author: "Example Company", Producer: "Legacy Writer", InvoiceId: "INV-927" })) {
      const actual = document.cos.resolve(dictGet(info!, key));
      expect(actual?.kind === "string" ? decodePdfString(actual) : undefined).toBe(value);
    }
    const custom = document.cos.resolveDict(dictGet(info!, "Custom"))!;
    expect(dictGet(custom, "Count")).toMatchObject({ kind: "number", value: 927 });
    expect(dictGet(custom, "Approved")).toMatchObject({ kind: "boolean", value: true });
    const tags = document.cos.resolveArray(dictGet(custom, "Tags"))!;
    expect(tags.items.map(item => { const value = document.cos.resolve(item); return value?.kind === "string" ? decodePdfString(value) : undefined; })).toEqual(["one", "two"]);
    expect(info!.entries.map(entry => entry.key.decoded).sort()).toEqual(["Author", "Custom", "InvoiceId", "Producer", "Title"]);
  });
}
