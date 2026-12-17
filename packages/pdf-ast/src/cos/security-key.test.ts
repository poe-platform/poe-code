import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";

for (const revision of [2, 3, 6] as const) it(`opens revision ${revision} with an explicit file key`, () => {
  const doc = PdfDocument.create(); doc.addPage();
  const bytes = doc.save({ encrypt: { userPassword: "reader", ownerPassword: "owner", revision } });
  const key = PdfDocument.load(bytes, { password: "reader" }).cos.encryption!.fileKey;
  expect(PdfDocument.load(bytes, { encryptionKey: key }).getPageCount()).toBe(1);
  expect(() => PdfDocument.load(bytes, { encryptionKey: key.subarray(1) })).toThrow("key length");
});

it("uses byte passwords verbatim for AES-256", () => {
  const doc = PdfDocument.create(); doc.addPage();
  const password = new Uint8Array([0xff, 0x80, 0x61]);
  const bytes = doc.save({ encrypt: { userPassword: password, ownerPassword: password } });
  expect(PdfDocument.load(bytes, { password }).getPageCount()).toBe(1);
  expect(() => PdfDocument.load(bytes, { password: "reader" })).toThrow();
});

it("reads legacy PDFDocEncoding passwords from Unicode", () => {
  const doc = PdfDocument.create(); doc.addPage();
  const bytes = doc.save({ encrypt: { revision: 3, userPassword: new Uint8Array([0xa0]) } });
  expect(PdfDocument.load(bytes, { password: "€" }).getPageCount()).toBe(1);
});
