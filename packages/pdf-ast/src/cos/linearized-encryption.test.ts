import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFileSync } from "node:fs";
import { it, expect } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument } from "../document.js";
import { dictGet } from "../ast.js";
import { PdfFileSource } from "../source.js";
import { parseCosDocument } from "./parser.js";
import { encryptCosDocument } from "./security.js";
import { encryptRetainedPdfChunks } from "./retained-encryption.js";

// Two generated pages encrypted by native qpdf with --encrypt reader owner 40.
const legacy = readFileSync(new URL("../fixtures/linearization-rc4-40.pdf", import.meta.url));

for (const revision of [2, 3, 6] as const) it.each([false, true])(`writes readable revision ${revision} linearization hints (retained: %s)`, async retained => {
  const doc = PdfDocument.create();
  doc.addPage().setRawContentStream("1 0 0 rg 10 20 30 40 re f\n");
  doc.addPage();
  const input = doc.save({ linearize: true });
  const options = revision === 2
    ? { encryption: parseCosDocument(legacy, { password: "reader" }).encryption! }
    : { revision, userPassword: "reader", ownerPassword: "owner" };
  let bytes: Uint8Array;
  if (retained) {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input", input);
    const source = await PdfFileSource.open(fs, "/input");
    try {
      const chunks = [];
      for await (const chunk of encryptRetainedPdfChunks(source, { fs: fs, directory: "/scratch" }, options)) chunks.push(chunk);
      bytes = new Uint8Array(Buffer.concat(chunks));
      expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
    } finally { await source.close(); }
  } else bytes = encryptCosDocument(parseCosDocument(input), options);
  for (const password of ["reader", "owner"]) {
    const parsed = parseCosDocument(bytes, { password });
    expect(parsed.encryption?.revision).toBe(revision);
    const hint = parsed.objects.get(2)!.value;
    expect(hint.kind).toBe("stream");
    if (hint.kind !== "stream") throw new Error("Missing hint stream");
    if (revision < 4) expect(dictGet(hint.dict, "Filter")).toBeUndefined();
    const plain = parseCosDocument(input).getDecodedStream(2)!;
    const decoded = parsed.getDecodedStream(2)!;
    // Encryption changes offsets, but the minimum page object count is stable.
    expect(decoded.subarray(0, 4)).toEqual(plain.subarray(0, 4));
    expect(PdfDocument.load(bytes, { password }).getPages()).toHaveLength(2);
  }
});
