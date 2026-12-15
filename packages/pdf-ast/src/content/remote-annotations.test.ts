import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { PdfDocument } from "../document.js";
import { extractPageAnnotations } from "./evaluator.js";
import { PdfFileSource } from "../source.js";
import { PdfRetainedDocument } from "../retained-document.js";

const input = new Uint8Array(readFileSync(new URL("../../../safe-bash-command-pdftotext/src/fixtures/html-remote-links.pdf", import.meta.url)));
const expected = [
  ["chapter.pdf", undefined], ["https://example.test/manual.pdf", undefined], ["https://example.test/page.html", undefined],
  ["chapter.pdf", 2], ["chapter.PDF", 1], ["chapter.pdf", undefined], ["chapter.PDF", undefined],
  ["unicode.pdf", 3], ["unicode.pdf", 4], ["unix.pdf", 5], [undefined, undefined], [undefined, undefined],
  ["chapter.Pdf", 8], ["chapter.txt", 9], ['part&"two.pdf', 10], ["x", 1], ["indirect.pdf", 11],
  [undefined, undefined], [undefined, undefined], ["ref.pdf", 1]
];

it("keeps remote file and explicit page destinations separate from local page links", () => {
  const document = PdfDocument.load(input);
  const annotations = extractPageAnnotations(document.cos, document.getPage(0).pageDict);
  expect(annotations.map(({ uri, remoteDestinationPage }) => [uri, remoteDestinationPage])).toEqual(expected);
  expect(annotations.every(annotation => annotation.destinationPage === undefined)).toBe(true);
});

it("retains remote destinations with caller-backed annotation reads and closes scratch storage", async () => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch");
  await writeFuseFile(fs, "/input.pdf", input);
  const source = await PdfFileSource.open(fs, "/input.pdf");
  const document = await PdfRetainedDocument.open(source, { fs, directory: "/scratch" });
  try {
    for await (const page of document.pages()) {
      const annotations = [];
      for await (const annotation of page.annotations()) annotations.push(annotation);
      expect(annotations.map(({ uri, remoteDestinationPage }) => [uri, remoteDestinationPage])).toEqual(expected);
      expect(annotations.every(annotation => annotation.destinationPage === undefined)).toBe(true);
    }
  } finally { await document.close(); await source.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
