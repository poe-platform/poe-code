import { readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

function report() {
  const doc = PdfDocument.create();
  const page = doc.addPage([612, 792]);
  for (const [text, y, size] of [
    ["Annual Report 2025", 720, 18],
    ["First paragraph line one of the body text.", 694, 10],
    ["First paragraph line two of the body text.", 682, 10],
    ["Second paragraph after an empty line.", 658, 10],
    ["It has two lines as well.", 646, 10],
  ] as const) page.drawText(text, { x: 72, y, size });
  return doc;
}

const expectedText = "Annual Report 2025\nFirst paragraph line one of the body text.\nFirst paragraph line two of the body text.\nSecond paragraph after an empty line.\nIt has two lines as well.\n\n\f";

for (const retained of [false, true]) {
  async function extract(bytes: Uint8Array, flags: string[]) {
    if (!retained) {
      const result = extractPdfToTextBytes(bytes, flags);
      assert.equal(result.exitCode, 0);
      assert.equal(result.stderr, "");
      return result.output;
    }
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.pdf", bytes);
    const args = createCommandArguments([...flags, "/input.pdf", "-"]);
    const chunks: Uint8Array[] = [];
    const result = await createPdftotextCommand().execute({
      command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
      stdin: (async function* () {})(), signal: new AbortController().signal,
      stdout: { async write(bytes: Uint8Array) { chunks.push(bytes.slice()); } },
      stderr: { async write(bytes: Uint8Array) { assert.fail(new TextDecoder().decode(bytes)); } },
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
    return Buffer.concat(chunks).toString();
  }

  it(`keeps a heading and paragraphs in one text flow (retained=${retained})`, async () => {
    assert.equal(await extract(report().save(), []), expectedText);
    assert.equal(await extract(report().save(), ["-nopgbrk", "-eol", "dos"]), expectedText.slice(0, -1).split("\n").join("\r\n"));
  });

  it(`wraps three blocks in one bbox flow (retained=${retained})`, async () => {
    const output = await extract(report().save(), ["-bbox-layout"]);
    assert.equal(output.split("<flow>").length - 1, 1);
    assert.equal(output.split("</flow>").length - 1, 1);
    assert.equal(output.split("<block ").length - 1, 3);
    assert.equal(output.split("<line ").length - 1, 5);
  });

  it(`numbers TSV paragraphs by flow and restarts block numbers (retained=${retained})`, async () => {
    const doc = report();
    doc.getPage(0).drawText("Next heading", { x: 72, y: 610, size: 18 });
    doc.getPage(0).drawText("Next body", { x: 72, y: 584, size: 10 });
    const output = await extract(doc.save(), ["-tsv"]);
    const rows = output.trim().split("\n").slice(2).map(row => row.split("\t"));
    assert.deepEqual(rows.filter(row => row[0] === "3").map(row => row.slice(1, 6)), [
      ["1", "0", "0", "0", "0"], ["1", "0", "1", "0", "0"], ["1", "0", "2", "0", "0"],
      ["1", "1", "0", "0", "0"], ["1", "1", "1", "0", "0"],
    ]);
    let block: string[] = [];
    for (const row of rows) {
      if (row[0] === "3") block = row;
      assert.deepEqual(row.slice(1, 4), block.slice(1, 4));
    }
    assert.equal(await extract(doc.save(), []), expectedText.slice(0, -1) + "Next heading\nNext body\n\n\f");
  });

  it(`preserves a flow when cropping its heading (retained=${retained})`, async () => {
    const flags = ["-y", "85", "-H", "80"];
    assert.equal(await extract(report().save(), flags), expectedText.slice(expectedText.indexOf("\n") + 1));
    const bbox = await extract(report().save(), [...flags, "-bbox-layout"]);
    assert.equal(bbox.split("<flow>").length - 1, 1);
    assert.equal(bbox.split("<block ").length - 1, 2);
    const tsv = await extract(report().save(), [...flags, "-tsv"]);
    assert.deepEqual(tsv.trim().split("\n").filter(row => row.endsWith("###FLOW###")).map(row => row.split("\t").slice(2, 4)), [["0", "0"], ["0", "1"]]);
  });

  it(`keeps separate columns and distant paragraphs in separate flows (retained=${retained})`, async () => {
    const doc = PdfDocument.create();
    const page = doc.addPage([612, 792]);
    for (const [x, text] of [[72, "Left"], [360, "Right"]] as const) {
      page.drawText(`${text} first`, { x, y: 720, size: 10 });
      page.drawText(`${text} second`, { x, y: 708, size: 10 });
      page.drawText(`${text} paragraph`, { x, y: 684, size: 10 });
    }
    assert.equal(await extract(doc.save(), []), "Left first\nLeft second\nLeft paragraph\n\nRight first\nRight second\nRight paragraph\n\n\f");
    const output = await extract(doc.save(), ["-bbox-layout"]);
    assert.equal(output.split("<flow>").length - 1, 2);
    const distant = report();
    distant.getPage(0).drawText("Footer", { x: 72, y: 72, size: 10 });
    assert.equal(await extract(distant.save(), []), expectedText.slice(0, -1) + "Footer\n\n\f");
  });
}
