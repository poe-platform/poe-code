import assert from "node:assert/strict";
import test from "node:test";
import {constants, crc32, deflateRawSync, deflateSync} from "node:zlib";
import {inspectPdf} from "./pdf.js";
import {inspectContainerOrWebp} from "./containers.js";
import {Resources} from "./resources.js";

const xml = Buffer.from('<rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:pdf="http://ns.adobe.com/pdf/1.3/" xmlns:dc="http://purl.org/dc/elements/1.1/" pdf:Producer="Shared metadata"><dc:title>Shared title</dc:title></rdf:Description><!--' + "padding ".repeat(9000) + '--></rdf:RDF>');

function pdf(data: Uint8Array): Uint8Array {
  return Buffer.concat([Buffer.from('%PDF-1.7\n1 0 obj << /Type /Metadata /Subtype /XML /Filter /FlateDecode >> stream\n'), data, Buffer.from('\nendstream\nendobj\n%%EOF')]);
}

function zip(data: Uint8Array): Uint8Array {
  const name = Buffer.from("docProps/core.xml"), local = Buffer.alloc(30), central = Buffer.alloc(46), end = Buffer.alloc(22);
  local.writeUInt32LE(0x04034b50);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc32(xml), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(xml.length, 22);
  local.writeUInt16LE(name.length, 26);
  central.writeUInt32LE(0x02014b50);
  central.writeUInt16LE(20, 4);
  central.set(local.subarray(4, 28), 6);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(local.length + name.length + data.length, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

for (const options of [{level: 0}, {strategy: constants.Z_FIXED}, {level: 6}]) {
  test(`ExifTool reads compressed PDF and ZIP metadata ${JSON.stringify(options)}`, () => {
    for (const data of [deflateRawSync(xml, options), deflateSync(xml, options)]) {
      const result = inspectPdf(pdf(data), new Resources({signal: new AbortController().signal}));
      assert.equal(result.tags.find(tag => tag.name === "Producer")?.value, "Shared metadata");
    }
    const result = inspectContainerOrWebp(zip(deflateRawSync(xml, options)), "DOCX", new Resources({signal: new AbortController().signal}));
    assert.equal(result?.tags.find(tag => tag.name === "FileType")?.value, "DOCX");
    assert.equal(result?.tags.find(tag => tag.name === "Title")?.value, "Shared title");
  });
}

test("ExifTool omits PDF metadata with invalid stored-block lengths", () => {
  const compressed = deflateRawSync(xml, {level: 0});
  compressed[3]! ^= 1;
  const result = inspectPdf(pdf(compressed), new Resources({signal: new AbortController().signal}));
  assert.equal(result.tags.find(tag => tag.name === "Producer"), undefined);
  const archive = inspectContainerOrWebp(zip(compressed), "DOCX", new Resources({signal: new AbortController().signal}));
  assert.equal(archive?.tags.find(tag => tag.name === "Title"), undefined);
});
