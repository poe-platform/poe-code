import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosRef, cosStream, serializeCosDocument } from "@poe-code/pdf-ast";
import { createCommandArguments } from "safe-bash-contracts";
import { expect, test } from "vitest";
import { createDiffpdfCommands } from "./index.js";

function pdf(content: string) {
  return serializeCosDocument({ rootRef: cosRef(1), objects: [
    { objectNumber: 1, generationNumber: 0, value: cosDict({ Type: cosName("Catalog"), Pages: cosRef(2) }) },
    { objectNumber: 2, generationNumber: 0, value: cosDict({ Type: cosName("Pages"), Count: cosNumber(1), Kids: cosArray([cosRef(3)]) }) },
    { objectNumber: 3, generationNumber: 0, value: cosDict({ Type: cosName("Page"), Parent: cosRef(2),
      MediaBox: cosArray([0, 0, 200, 200].map(value => cosNumber(value))), Contents: cosRef(4),
      Resources: cosDict({ Font: cosDict(Object.fromEntries(["Courier", "Courier-Bold"].map((name, i) =>
        [`F${i + 1}`, cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName(name) })]))) }) }) },
    { objectNumber: 4, generationNumber: 0, value: cosStream(new TextEncoder().encode(content)) },
  ] });
}
const original = "BT /F1 10 Tf 20 100 Td (ABC) Tj ET";
async function compare(a: string, b: string, mode = "--layout", alias = "diffpdf", args: string[] = []) {
  const fs = createMemoryFuseFileSystem();
  const before = pdf(a), after = pdf(b);
  await writeFuseFile(fs, "/a.pdf", before); await writeFuseFile(fs, "/b.pdf", after);
  let stdout = "", stderr = "";
  const result = await createDiffpdfCommands().find(command => command.name === alias)!.execute({
    command: alias, args: createCommandArguments([mode, ...args, "/a.pdf", "/b.pdf"]).args,
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  expect(await readFuseFile(fs, "/a.pdf")).toEqual(before);
  expect(await readFuseFile(fs, "/b.pdf")).toEqual(after);
  return { ...result, stdout, stderr };
}

test.each([
  ["interior glyph position", "BT /F1 10 Tf 20 100 Td [(A) -50 (B) 50 (C)] TJ ET"],
  ["interior glyph font", "BT /F1 10 Tf 20 100 Td (A) Tj /F2 10 Tf (B) Tj /F1 10 Tf (C) Tj ET"],
  ["interior glyph size", "BT /F1 10 Tf 20 100 Td (A) Tj /F1 9 Tf (B) Tj /F1 10 Tf 1 0 0 1 32 100 Tm (C) Tj ET"],
])("layout detects %s within unchanged word summaries", async (_name, changed) => {
  const summaries = (content: string) => PdfDocument.load(pdf(content)).getPage(0).extractPage().blocks.flatMap(block =>
    block.lines.map(line => ({ text: line.text, bbox: line.bbox, words: line.words.map(({ text, bbox, fontSize, fontName }) => ({ text, bbox, fontSize, fontName })) })));
  expect(summaries(changed)).toEqual(summaries(original));
  expect(await compare(original, changed, "--text")).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  expect(await compare(original, changed)).toEqual({ exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
});

test.each([
  [20, 20, 0],
  [20.0004, 20.0008, 0],
  [20, 20.002, 1],
])("layout compares coordinate differences with tolerance: %s to %s", async (a, b, exitCode) => {
  expect(await compare(`BT /F1 10 Tf ${a} 100 Td (ABC) Tj ET`, `BT /F1 10 Tf ${b} 100 Td (ABC) Tj ET`))
    .toEqual({ exitCode, stdout: exitCode ? "Page 1 differs (layout)\n" : "", stderr: "" });
});

test("pdfdiff detects interior changes and excludes margin glyphs", async () => {
  const changed = "BT /F1 10 Tf 20 100 Td [(A) -50 (B) 50 (C)] TJ ET";
  expect(await compare(original, changed, "--layout", "pdfdiff"))
    .toEqual({ exitCode: 1, stdout: "Page 1 differs (layout)\n", stderr: "" });
  expect(await compare(original, changed, "--layout", "pdfdiff", ["--margins", "0,0,0,50"]))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
});

// Text-show operator identities and character encodings are serialization details.
test("equivalent split text operators preserve layout", async () => {
  expect(await compare(original, "BT /F1 10 Tf 20 100 Td (A) Tj (B) Tj (C) Tj ET"))
    .toEqual({ exitCode: 0, stdout: "", stderr: "" });
});
