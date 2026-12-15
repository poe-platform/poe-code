import { deflateSync, inflateSync } from "node:zlib";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfRetainedDocument } from "../retained-document.js";
import { saveRetainedDocumentChunks } from "../edit/retained-save.js";
import { PdfFileSource } from "../source.js";
import { parseCosDocument } from "./parser.js";
import { parseCosRangeObject } from "./range-parser.js";

/** A hand-built PDF with accurate xref offsets and an independently encoded stream. */
function streamBoundaryPdf(separator: string, payload: Uint8Array, length: number, compressed: boolean, indirect = false): Uint8Array {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 100] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>",
    `<< /Length ${indirect ? "6 0 R" : length}${compressed ? " /Filter /FlateDecode" : ""} >>\nstream${separator}${Buffer.from(payload).toString("latin1")}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  if (indirect) objects.push(String(length));
  let text = "%PDF-1.4\n";
  const offsets = objects.map((body, index) => {
    const offset = text.length;
    text += `${index + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const xref = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(offset => String(offset).padStart(10, "0") + " 00000 n \n").join("")}`;
  return new Uint8Array(Buffer.from(text + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`, "latin1"));
}

const content = Buffer.from("BT /F1 18 Tf 20 50 Td (VISIBLE CONTENT) Tj ET");
for (const padding of ["", " ", "\t", " \t "]) {
  for (const eol of ["\r", "\n", "\r\n"]) {
    it.each(["flate", "whitespace", "nul"])(`preserves stream bytes after ${JSON.stringify(padding + eol)} (%s)`, async mode => {
      const compressed = mode === "flate";
      const payload = new Uint8Array(compressed ? deflateSync(content) : Buffer.from(mode === "nul" ? "\0PAYLOAD" : " \t\0\r\nPAYLOAD"));
      for (const length of [payload.length, 1]) {
        const bytes = streamBoundaryPdf(padding + eol, payload, length, compressed);
        const warnings: string[] = [];
        const buffered = parseCosDocument(bytes, { onWarning: message => warnings.push(message) });
        const object = buffered.objects.get(4)!;
        expect(object.value).toMatchObject({ kind: "stream", rawBytes: payload });
        if (padding) expect(warnings).toContainEqual(expect.stringContaining("Recovered stream whitespace"));
        if (object.value.kind === "stream" && compressed) expect(inflateSync(object.value.rawBytes)).toEqual(content);
        const fs = createMemoryFuseFileSystem();
        await writeFuseFile(fs, "/in.pdf", bytes);
        // A one-byte window splits every possible separator boundary.
        const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 1, cacheBytes: 2 });
        try {
          warnings.length = 0;
          const ranged = await parseCosRangeObject(source, object.span!.start, { onWarning: message => warnings.push(message) });
          const actual = bytes.subarray(ranged.stream!.start, ranged.stream!.end);
          expect(actual).toEqual(payload);
          if (compressed) expect(inflateSync(actual)).toEqual(content);
          if (padding) expect(warnings).toContainEqual(expect.stringContaining("Recovered stream whitespace"));
          await mkdirFusePath(fs, "/scratch");
          const storage = { fs, directory: "/scratch" };
          const document = await PdfRetainedDocument.open(source, storage, { recovery: "repair" });
          try {
            const chunks = [];
            for await (const chunk of saveRetainedDocumentChunks(document, storage)) chunks.push(chunk);
            const output = PdfDocument.load(new Uint8Array(Buffer.concat(chunks)));
            const stream = output.cos.getObject(4);
            expect(stream).toMatchObject({ kind: "stream", rawBytes: payload });
            if (stream?.kind === "stream" && compressed) {
              expect(inflateSync(stream.rawBytes)).toEqual(content);
              expect(output.extractText()).toContain("VISIBLE CONTENT");
            }
          } finally { await document.close(); }
          expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
        } finally { await source.close(); }
      }
    });
  }
}

it("keeps leading payload padding when there is no line ending to recover", async () => {
  const payload = new Uint8Array(Buffer.from(" \tPAYLOAD"));
  const bytes = streamBoundaryPdf("", payload, payload.length, false);
  const buffered = parseCosDocument(bytes);
  expect(buffered.getObject(4)).toMatchObject({ kind: "stream", rawBytes: payload });
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
  const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 16, cacheBytes: 32 });
  try {
    const object = await parseCosRangeObject(source, buffered.objects.get(4)!.span!.start);
    expect(bytes.subarray(object.stream!.start, object.stream!.end)).toEqual(payload);
  } finally { await source.close(); }
});

it("yields long delimiter recovery to cancellation without taking source ownership", async () => {
  const bytes = new TextEncoder().encode("1 0 obj << /Length 1 >> stream" + " ".repeat(16384) + "\nx\nendstream\nendobj");
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
  const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 32, cacheBytes: 64 });
  const controller = new AbortController(), reason = new Error("cancel delimiter recovery");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(parseCosRangeObject(source, 0, { signal: controller.signal })).rejects.toBe(reason);
    expect(await source.read(0, 1)).toEqual(bytes.subarray(0, 1));
  } finally { clearTimeout(timer); await source.close(); }
});

for (const indirect of [false, true]) {
  for (const marker of ["endstreamSuffix", "endstreaming", "endstream", "prefixendstream", "(endstream)"]) {
    it.each(["short", "long", "accurate"])(`QPDF recovery respects the suffix boundary for ${marker}, indirect=${indirect}, %s`, async mode => {
      const before = "0 0 1 rg 12 70 30 20 re f\n% ";
      const payload = new TextEncoder().encode(`${before}${marker}\n0 1 0 rg 12 12 30 30 re f`);
      const length = mode === "accurate" ? payload.length : mode === "short" ? 1 : payload.length + 10000;
      const bytes = streamBoundaryPdf("\n", payload, length, false, indirect);
      const options = { streamRecovery: "qpdf" as const };
      const buffered = parseCosDocument(bytes, options);
      const truncated = mode !== "accurate" && !["endstreamSuffix", "endstreaming"].includes(marker);
      const expected = truncated ? payload.subarray(0, before.length + marker.indexOf("endstream")) : payload;
      expect(buffered.getObject(4)).toMatchObject({ kind: "stream", rawBytes: expected });
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", bytes);
      const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 1, cacheBytes: 2 });
      try {
        const ranged = await parseCosRangeObject(source, buffered.objects.get(4)!.span!.start, {
          ...options, resolveLength: async () => length,
        });
        expect(bytes.subarray(ranged.stream!.start, ranged.stream!.end)).toEqual(expected);
      } finally { await source.close(); }
      const actual = PdfDocument.load(bytes, options);
      const reference = PdfDocument.load(streamBoundaryPdf("\n", expected, expected.length, false));
      expect(actual.getPage(0).renderToBitmap({ scale: 1 })).toEqual(reference.getPage(0).renderToBitmap({ scale: 1 }));
      expect(PdfDocument.load(actual.save()).getPage(0).renderToBitmap({ scale: 1 })).toEqual(reference.getPage(0).renderToBitmap({ scale: 1 }));
    });
  }
}
