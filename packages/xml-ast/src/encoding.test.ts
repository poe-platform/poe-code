import { describe, expect, it } from "vitest";
import { parseXml, parseXmlStream } from "./index.js";

describe.each([
  ["UTF-16", "UTF-16LE"],
  ["UTF-16", "utf-16le"],
  ["utf-16", "uTf-16Le"],
  ["UTF-16", "UTF-16BE"],
  ["UTF-16", "utf-16be"],
  ["uTf-16", "uTf-16Be"],
  ["UTF-16LE", "utf-16le"],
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
