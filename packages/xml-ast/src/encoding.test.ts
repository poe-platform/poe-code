import { describe, expect, it } from "vitest";
import { parseXml, parseXmlSourceSteps, parseXmlStream } from "./index.js";

describe.each([
  "ASCII", "US-ASCII", "ANSI_X3.4-1968", "ISO-8859-2", "ISO-8859-15",
  "Windows-1252", "CP1252", "LATIN2", "Shift_JIS", "SHIFT-JIS", "SJIS", "MS_KANJI", "EUC-JP",
  "UTF-8", "ISO-8859-1", "LATIN1",
])("decoded %s declarations", encoding => {
  const declaration = `<?xml version="1.0" encoding="${encoding}"?>`;
  const value = "café Ł € 日本 😀";
  const xml = `${declaration}<r>${value}</r>`;

  it("preserves the declaration and logical value", () => {
    const root = parseXml(xml, { expectedEncoding: encoding.toLowerCase() });
    expect(root.declaration).toBe(declaration);
    expect(root.text).toBe(value);
  });

  it("parses an external source one character at a time", () => {
    const parser = parseXmlSourceSteps(undefined, { expectedEncoding: encoding.toLowerCase() });
    let step = parser.next();
    while (!step.done) {
      if (typeof step.value !== "number") {
        const request = step.value;
        request.value = xml.slice(request.offset, request.offset + 1);
        request.complete = request.offset + request.value.length === xml.length;
      }
      step = parser.next();
    }
    expect(step.value.declaration).toBe(declaration);
    expect(step.value.text).toBe(value);
  });

  it.each([1, 512])("preserves streamed text in %i-unit chunks", async size => {
    function* chunks() {
      for (let offset = 0; offset < xml.length; offset += size) yield xml.slice(offset, offset + size);
    }
    const root = await parseXmlStream(chunks(), { expectedEncoding: encoding.toLowerCase() });
    expect(root.declaration).toBe(declaration);
    expect(root.text).toBe(value);
  });

  it("retains expectedEncoding agreement checks", async () => {
    const limits = { expectedEncoding: "UTF-16LE" };
    expect(() => parseXml(xml, limits)).toThrow("unsupported XML declaration");
    await expect(parseXmlStream([xml], limits)).rejects.toThrow("unsupported XML declaration");
  });
});

describe.each([
  ["UTF-16", "UTF-16LE"],
  ["UTF-16", "utf-16le"],
  ["utf-16", "uTf-16Le"],
  ["UTF-16", "UTF-16BE"],
  ["UTF-16", "utf-16be"],
  ["uTf-16", "uTf-16Be"],
  ["UTF-16LE", "utf-16le"],
  ["UTF-32BE", "utf-32be"],
  ["utf-32be", "UTF-32BE"],
  ["utf-16le", "uTf-16Le"],
  ["UTF-16BE", "utf-16be"],
  ["utf-16be", "uTf-16Be"],
  ["UTF-8", "uTf-8"],
])("declaration %s matches expected encoding %s", (encoding, expectedEncoding) => {
  const xml = `<?xml version="1.0" encoding="${encoding}"?><r>é😀</r>`;

  it("parses decoded text", () => {
    expect(parseXml(xml, { expectedEncoding })).toEqual(parseXml(xml));
  });

  it.each([1, 512])("parses decoded text in %i-unit chunks", async size => {
    function* chunks() {
      for (let offset = 0; offset < xml.length; offset += size) yield xml.slice(offset, offset + size);
    }
    await expect(parseXmlStream(chunks(), { expectedEncoding })).resolves.toEqual(parseXml(xml));
  });
});

describe.each([
  ["UTF-16", "uTf-8"],
  ["UTF-16LE", "utf-8"],
  ["UTF-32BE", "UTF-8"],
  ["UTF-32BE", "UTF-32LE"],
  ["UTF-16BE", "utf-8"],
  ["UTF-8", "utf-16le"],
  ["UTF-8", "uTf-16Be"],
  ["UTF-16LE", "utf-16be"],
  ["UTF-16BE", "uTf-16Le"],
])("declaration %s rejects expected encoding %s", (encoding, expectedEncoding) => {
  const xml = `<?xml version="1.0" encoding="${encoding}"?><r/>`;

  it("rejects decoded text with a mismatched encoding", () => {
    expect(() => parseXml(xml, { expectedEncoding })).toThrow("unsupported XML declaration");
  });

  it("rejects streamed text with a mismatched encoding", async () => {
    await expect(parseXmlStream([xml], { expectedEncoding })).rejects.toThrow("unsupported XML declaration");
  });
});
