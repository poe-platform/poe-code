import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it, vi } from "vitest";
import { PdfError } from "../errors.js";
import { PdfMemoryBudget } from "../memory-budget.js";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { PdfFileSource } from "../source.js";
import { saveRetainedDocumentChunks } from "../edit/retained-save.js";

function input(damage: "none" | "generation" | "identity" | "offset") {
  const content = "0 0.5 0 rg 20 20 80 20 re f\n";
  const bodies = [
    "1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n",
    "2 0 obj << /Type /Pages /Count 1 /Kids [3 0 R] >> endobj\n",
    "3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 240 120] /Contents 4 0 R >> endobj\n",
    `4 0 obj << /Length ${content.length} >> stream\n${content}endstream\nendobj\n`,
    "5 1 obj << /Title (Final invoice) /Subject (Reused metadata generation) /Author (PDF audit) >> endobj\n",
  ];
  let text = "%PDF-1.7\n";
  const offsets = bodies.map(body => { const offset = text.length; text += body; return offset; });
  const xref = text.length;
  const rows = offsets.map((offset, i) => {
    const actual = i === 4 && damage === "identity" ? offsets[0]! : i === 4 && damage === "offset" ? offset + 4 : offset;
    return `${String(actual).padStart(10, "0")} ${i === 4 && damage !== "generation" ? "00001" : "00000"} n \n`;
  });
  return new TextEncoder().encode(text + `xref\n0 6\n0000000000 65535 f \n${rows.join("")}trailer << /Size 6 /Root 1 0 R /Info 5 1 R >>\nstartxref\n${xref}\n%%EOF\n`);
}

for (const damage of ["none", "generation", "identity", "offset"] as const) {
  it(`retained repair rebuilds ${damage} membership before rewriting metadata`, async () => {
    const fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", input(damage));
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 128, cacheBytes: 256 });
    const storage = { fs, directory: "/scratch" };
    const warnings: string[] = [];
    let document: PdfRetainedDocument | undefined;
    try {
      if (damage !== "none") {
        const strict = await PdfRetainedDocument.open(source, storage);
        try { await expect(strict.objects.get(5, damage === "generation" ? 0 : 1)).rejects.toMatchObject({ code: "E_PARSE" }); }
        finally { await strict.close(); }
      }
      document = await PdfRetainedDocument.open(source, storage, { recovery: "repair", xref: { xrefMode: "qpdf" }, onWarning: message => warnings.push(message) });
      const chunks: Uint8Array[] = [];
      for await (const chunk of saveRetainedDocumentChunks(document, storage, { streamMode: "preserve" })) chunks.push(chunk);
      const reopened = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)), { recovery: "strict" });
      expect(reopened.getPageCount()).toBe(1);
      expect(reopened.getPage(0).getMediaBox()).toEqual([0, 0, 240, 120]);
      expect(reopened.cos.getInfoString("Title")).toBe("Final invoice");
      expect(reopened.cos.getInfoString("Subject")).toBe("Reused metadata generation");
      expect(reopened.cos.getInfoString("Author")).toBe("PDF audit");
      expect(await document.crossReference.index.get(5)).toMatchObject({ generationNumber: 1 });
      expect(await document.objects.get(5, 0)).toBeUndefined();
      expect((await document.objects.get(5, 1))?.generationNumber).toBe(1);
      expect(warnings.some(message => message.includes("reconstructing"))).toBe(damage !== "none");
    } finally {
      await document?.close(); await source.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}

for (const mode of ["backing", "limit", "cancel"] as const) {
  it(`header validation preserves ${mode} failures without reconstruction`, async () => {
    const fs = createMemoryFuseFileSystem(), bytes = input("generation");
    await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", bytes);
    const memoryBudget = new PdfMemoryBudget(16 * 1024 * 1024), controller = new AbortController();
    const source = await PdfFileSource.open(fs, "/input", { chunkBytes: 128, cacheBytes: 256, memoryBudget });
    const position = new TextDecoder().decode(bytes).indexOf("5 1 obj");
    const failure = new PdfError(mode === "limit" ? "E_LIMIT" : "E_PARSE", `caller ${mode} failure`);
    const read = source.read.bind(source), warnings: string[] = [];
    const spy = vi.spyOn(source, "read").mockImplementation(async (...args) => {
      if (args[0] === position) {
        if (mode === "cancel") controller.abort(failure);
        throw failure;
      }
      return read(...args);
    });
    let document: PdfRetainedDocument | undefined;
    try {
      await expect(PdfRetainedDocument.open(source, { fs, directory: "/scratch", memoryBudget }, {
        recovery: "repair", signal: controller.signal, onWarning: message => warnings.push(message),
      }).then(value => { document = value; })).rejects.toBe(failure);
      expect(warnings).toEqual([]);
    } finally {
      spy.mockRestore(); await document?.close(); await source.close();
      expect(memoryBudget.liveBytes).toBe(0);
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}

for (const root of ["missing", "free"] as const) {
  it(`preserves QPDF's ${root} root rejection before repairing other object identities`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextDecoder().decode(input("generation"));
    const previous = original.slice(original.lastIndexOf("startxref\n") + 10).split("\n")[0];
    const bytes = new TextEncoder().encode(original + `xref\n${root === "free" ? "1 1\n0000000000 00001 f" : "5 1\n0000000001 00000 n"} \ntrailer << /Size 6 /Prev ${previous}${root === "free" ? " /Root 1 0 R" : ""} >>\nstartxref\n${original.length}\n%%EOF\n`);
    await mkdirFusePath(fs, "/scratch");
    await writeFuseFile(fs, "/input", bytes);
    const source = await PdfFileSource.open(fs, "/input");
    const warnings: string[] = [];
    let document: PdfRetainedDocument | undefined;
    try {
      document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch" }, {
        recovery: "repair", xref: { xrefMode: "qpdf" }, onWarning: message => warnings.push(message),
      });
      expect(document.crossReference.revisionCount).toBe(2);
      expect((await document.objects.get(1, 0))?.value.kind).toBe(root === "free" ? undefined : "dict");
      expect(warnings).toEqual([]);
    } finally {
      await document?.close(); await source.close();
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    }
  });
}
