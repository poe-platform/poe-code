import { expect, it } from "vitest";
import { readPackage, snapshotParts } from "./assertions.js";
import { writeArchive } from "../src/index.js";
import { textContext } from "./fixtures/text.js";

const encoder = new TextEncoder();

it("snapshots exact XML and relationships in stable part order", () => {
  const xml = '\ufeff<d:document xmlns:d="urn:document"><d:t xml:space="preserve"> A  B\r\n</d:t><!--keep--><?audit original?></d:document>';
  const relationships = '<Relationships><Relationship Id="r7" Target="media/image.png"/></Relationships>';
  const parts = new Map([
    ["word/document.xml", encoder.encode(xml)],
    ["word/_rels/document.xml.rels", encoder.encode(relationships)]
  ]);
  const snapshot = snapshotParts(parts);
  expect(Object.keys(snapshot)).toEqual(["word/_rels/document.xml.rels", "word/document.xml"]);
  expect(snapshot).toEqual({ "word/document.xml": xml, "word/_rels/document.xml.rels": relationships });
  expect(snapshotParts(new Map([...parts].reverse()))).toEqual(snapshot);
  expect(snapshotParts(new Map([["word/document.xml", encoder.encode(xml.replace('urn:document', 'urn:other'))]])))
    .not.toEqual({ "word/document.xml": snapshot["word/document.xml"] });
});

it("records every binary part without expanding bytes into giant snapshots", () => {
  expect(snapshotParts(new Map([["word/media/image.bin", encoder.encode("abc")]]))).toEqual({
    "word/media/image.bin": {
      bytes: 3,
      sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    }
  });
  expect(snapshotParts(new Map([["word/media/image.bin", encoder.encode("abd")]])))
    .not.toEqual(snapshotParts(new Map([["word/media/image.bin", encoder.encode("abc")]])));
});

it("refuses invalid UTF-8 XML instead of hiding changed bytes behind replacement characters", () => {
  expect(() => snapshotParts(new Map([["word/document.xml", Uint8Array.of(0xff)]]))).toThrow();
});

it("ignores ZIP compression, member order and timestamps while retaining all part contents", async () => {
  const members = [
    { name: "word/document.xml", bytes: encoder.encode('<w:document xmlns:w="urn:word"><w:t>A  B</w:t></w:document>') },
    { name: "word/media/image.bin", bytes: Uint8Array.of(0, 1, 254, 255) }
  ];
  const outputs: Uint8Array[] = [];
  for (const compression of ["store", "deflate"] as const) {
    const chunks: Uint8Array[] = [];
    const ordered = compression === "store" ? members : [...members].reverse();
    await writeArchive({ comment: new Uint8Array(), members: ordered.map(member => ({
      ...member, directory: false, modified: new Date(compression === "store" ? "2025-01-01Z" : "2026-01-01Z")
    })) }, { async write(chunk) { chunks.push(chunk); } }, { order: "input", compression }, textContext);
    outputs.push(new Uint8Array(Buffer.concat(chunks)));
  }
  expect(outputs[0]).not.toEqual(outputs[1]);
  expect(snapshotParts(readPackage(outputs[0]!))).toEqual(snapshotParts(readPackage(outputs[1]!)));
});
