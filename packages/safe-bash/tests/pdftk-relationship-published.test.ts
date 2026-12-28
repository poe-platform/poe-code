import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument, decodePdfString, dictGet } from "@poe-code/pdf-ast";
import { Shell } from "../src/shell/index.js";
import { pdftkCommands } from "../src/commands/pdftk/index.js";

test("bundled PDFtk associates only the requested payload with its source relationship", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(pdftkCommands());
  try {
    const input = PdfDocument.create(); input.addPage();
    const payload = Uint8Array.of(0, 42, 255);
    await writeFuseFile(fs, "/in.pdf", input.save());
    await writeFuseFile(fs, "/table.csv", payload);
    for (const path of ["/relation", "/Source"]) await writeFuseFile(fs, path, Uint8Array.of(99));
    const result = await shell.exec("pdftk in.pdf attach_files table.csv relation Source output out.pdf");
    assert.equal(result.exitCode, 0, result.stderr); assert.equal(result.stderr, "");
    const output = PdfDocument.load(await readFuseFile(fs, "/out.pdf")), root = output.cos.resolveDict(output.cos.rootRef)!;
    const names = output.cos.resolveDict(dictGet(root, "Names"))!, tree = output.cos.resolveDict(dictGet(names, "EmbeddedFiles"))!;
    const pairs = output.cos.resolveArray(dictGet(tree, "Names"))!.items;
    assert.equal(pairs.length, 2);
    const key = pairs[0]!; assert.equal(key.kind, "string");
    if (key.kind !== "string") throw new Error("Missing attachment name");
    assert.equal(decodePdfString(key), "table.csv");
    const af = output.cos.resolveArray(dictGet(root, "AF"))!.items;
    assert.equal(af.length, 1);
    const reference = pairs[1]!, association = af[0]!;
    assert.equal(reference.kind, "ref"); assert.equal(association.kind, "ref");
    if (reference.kind !== "ref" || association.kind !== "ref") throw new Error("Missing Filespec reference");
    assert.equal(association.objectNumber, reference.objectNumber);
    assert.equal(association.generationNumber, reference.generationNumber);
    const spec = output.cos.resolveDict(reference)!;
    assert.equal(dictGet(spec, "AFRelationship")?.kind, "name");
    const relationship = dictGet(spec, "AFRelationship")!;
    if (relationship.kind !== "name") throw new Error("Missing relationship");
    assert.equal(relationship.decoded, "Source");
    await mkdirFusePath(fs, "/extracted");
    const unpack = await shell.exec("pdftk out.pdf unpack_files output extracted");
    assert.equal(unpack.exitCode, 0, unpack.stderr);
    assert.deepEqual(await readFuseFile(fs, "/extracted/table.csv"), payload);
  } finally { await shell.dispose(); await fs.destroy(); }
});
