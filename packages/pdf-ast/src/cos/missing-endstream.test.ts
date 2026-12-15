import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { PdfFileSource } from "../source.js";
import { parseCosDocument } from "./parser.js";
import { parseCosRangeObject } from "./range-parser.js";

for (const name of ["missing", "valid", "read", "literal"]) {
  it(`retains the exact content at a missing stream terminator: ${name}`, async () => {
    // Recorded QPDF 12.4.2/PDFtk 3.3.3 reproduction, shared with Rust.
    const bytes = new Uint8Array(readFileSync(new URL(`../fixtures/missing-endstream/${name}.pdf`, import.meta.url)));
    const original = bytes.slice();
    const text = Buffer.from(bytes).toString();
    const start = text.indexOf("stream\n") + 7;
    const recovered = name === "missing" || name === "read";
    const end = recovered ? text.indexOf("endobj", start) : text.lastIndexOf("endstream");
    const expected = bytes.subarray(start, end);
    if (name === "missing") expect(expected.length).toBe(80);
    for (const streamRecovery of [undefined, "qpdf"] as const) {
      const warnings: string[] = [];
      const options = { ...(streamRecovery ? { streamRecovery } : {}), onWarning: (message: string) => warnings.push(message) };
      const document = parseCosDocument(bytes, options);
      expect(document.getObject(5)).toMatchObject({ kind: "stream", rawBytes: expected });
      expect(warnings.some(message => message.includes("Recovered stream length"))).toBe(recovered);
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/in.pdf", bytes);
      const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 1, cacheBytes: 2 });
      try {
        warnings.length = 0;
        const object = await parseCosRangeObject(source, document.objects.get(5)!.span!.start, options);
        expect(bytes.subarray(object.stream!.start, object.stream!.end)).toEqual(expected);
        expect(warnings.some(message => message.includes("Recovered stream length"))).toBe(recovered);
      } finally { await source.close(); }
    }
    const document = PdfDocument.load(bytes);
    expect(document.extractText()).toContain(name === "read" ? "ALPHA REPORT" : name === "literal" ? "literal endstream and endobj text" : "ORIGINAL CONTENT");
    const saved = PdfDocument.load(document.save());
    const reference = name === "missing"
      ? PdfDocument.load(new Uint8Array(readFileSync(new URL("../fixtures/missing-endstream/valid.pdf", import.meta.url))))
      : document;
    expect(saved.getPage(0).renderToBitmap({ scale: 0.5 })).toEqual(reference.getPage(0).renderToBitmap({ scale: 0.5 }));
    expect(bytes).toEqual(original);
  });
}

it("bounds missing-terminator recovery and preserves existing endstream recovery", async () => {
  for (const [tail, length, expected] of [
    ["q Q\nendobj\n6 0 obj << /Length 1 >> stream\nZ\nendstream endobj", 3, "q Q\n"],
    ["q Q\r\n% note\nendobj", 3, "q Q\r\n% note\n"],
    ["q Q\nendstream\nendobj", 13, "q Q"],
    ["q Q\nendob", 3, undefined],
    ["q Q\nendobject", 3, undefined],
    ["q Q\n6 0 obj 42 endobj", 3, undefined],
    ["q Q", 30, undefined],
  ] as const) {
    const body = `%PDF-1.7\n1 0 obj << /Length ${length} >> stream\n${tail}\n`;
    const bytes = new TextEncoder().encode(body + `xref\n0 2\n0000000000 65535 f \n0000000009 00000 n \ntrailer << /Size 2 /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`);
    const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
    const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 1, cacheBytes: 2 });
    try {
      for (const streamRecovery of [undefined, "qpdf"] as const) {
        const options = streamRecovery ? { streamRecovery } : {};
        if (expected === undefined) expect(() => parseCosDocument(bytes, options)).toThrow("Missing endstream");
        else expect(parseCosDocument(bytes, options).getObject(1)).toMatchObject({ kind: "stream", rawBytes: new TextEncoder().encode(expected) });
        const parsed = parseCosRangeObject(source, 9, options);
        if (expected === undefined) await expect(parsed).rejects.toThrow("Missing endstream");
        else {
          const object = await parsed;
          expect(Buffer.from(bytes.subarray(object.stream!.start, object.stream!.end)).toString()).toBe(expected);
        }
      }
    } finally { await source.close(); }
  }
});

it("cancels recovery while retaining caller ownership of the source", async () => {
  const bytes = new TextEncoder().encode("1 0 obj << /Length 3 >> stream\nq Q" + " ".repeat(16384) + "endobj");
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/in.pdf", bytes);
  const source = await PdfFileSource.open(fs, "/in.pdf", { chunkBytes: 32, cacheBytes: 64 });
  const controller = new AbortController(), reason = new Error("cancel missing endstream recovery");
  const timer = setTimeout(() => controller.abort(reason), 0);
  try {
    await expect(parseCosRangeObject(source, 0, { signal: controller.signal })).rejects.toBe(reason);
    expect(await source.read(0, 1)).toEqual(bytes.subarray(0, 1));
  } finally { clearTimeout(timer); await source.close(); }
});
