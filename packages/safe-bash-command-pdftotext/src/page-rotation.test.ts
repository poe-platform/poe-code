import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument, cosArray, cosNumber, cosDict, cosName, cosString, dictGet, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, runPdftohtmlCli, createPdftotextCommand, extractPdfToTextBytes } from "./index.js";

function report(rotation: 0 | 90 | 180 | 270, inherited = false, crop = false, storedRotation: number = rotation) {
  const doc = PdfDocument.create(), sideways = rotation === 90 || rotation === 270;
  const page = doc.addPage(sideways ? [612, 792] : [792, 612]);
  page.drawText("", { x: 0, y: 0, size: 14 });
  const matrix = rotation === 90 ? "0 1 -1 0 612 0" : rotation === 180 ? "-1 0 0 -1 792 612" : rotation === 270 ? "0 -1 1 0 0 792" : "1 0 0 1 0 0";
  page.setRawContentStream(`q ${matrix} cm BT /F1 14 Tf 72 540 Td (Landscape Report Title) Tj ET BT /F1 11 Tf 72 500 Td (First line of the landscape page.) Tj 0 -16 Td (Second line of the landscape page.) Tj 0 -16 Td (Third line.) Tj ET BT /F1 11 Tf 500 500 Td (Right side note) Tj ET Q`);
  if (inherited) dictSet(doc.cos.resolveDict(dictGet(page.pageDict, "Parent"))!, "Rotate", cosNumber(storedRotation));
  else dictSet(page.pageDict, "Rotate", cosNumber(storedRotation));
  if (crop) {
    const box = rotation === 90 ? [32, 40, 192, 650] : rotation === 180 ? [142, 32, 752, 192] : rotation === 270 ? [420, 142, 580, 752] : [40, 420, 650, 580];
    dictSet(page.pageDict, "CropBox", cosArray(box.map(value => cosNumber(value))));
  }
  return doc.save();
}

async function extract(input: Uint8Array, flags: string[], retained: boolean) {
  if (!retained) {
    const result = extractPdfToTextBytes(input, flags);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    return result.output;
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.pdf", input);
  const args = createCommandArguments([...flags, "/input.pdf", "-"]), chunks: Uint8Array[] = [];
  const result = await createPdftotextCommand().execute({
    command: "pdftotext", args: args.args, argumentValues: args, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return Buffer.concat(chunks).toString();
}

for (const retained of [false, true]) {
  for (const rotation of [90, 180, 270] as const) {
    for (const flags of [[], ["-layout"], ["-raw"], ["-bbox"], ["-bbox-layout"], ["-tsv"], ["-x", "0", "-y", "0", "-W", "400", "-H", "200"], ["-r", "144", "-x", "0", "-y", "0", "-W", "800", "-H", "400"]]) {
      it(`uses displayed text coordinates at ${rotation} degrees (${flags.join(" ") || "logical"}, retained=${retained})`, async () => {
        const actual = await extract(report(rotation), flags, retained);
        let expected = await extract(report(0), flags, retained);
        // Poppler reports unrotated page dimensions, but displayed word boxes.
        if (rotation !== 180) expected = expected.replace('width="792.000000" height="612.000000"', 'width="612.000000" height="792.000000"').replace("792.000000\t612.000000\t-1\t###PAGE###", "612.000000\t792.000000\t-1\t###PAGE###");
        if (flags.includes("-tsv")) {
          const actualRows = actual.trimEnd().split("\n").map(row => row.split("\t"));
          const expectedRows = expected.trimEnd().split("\n").map(row => row.split("\t"));
          assert.equal(actualRows.length, expectedRows.length);
          actualRows.forEach((row, i) => row.forEach((cell, j) => {
            // Font metric subtraction can cross a two-decimal rounding tie.
            if (i > 0 && j >= 6 && j <= 9) assert.ok(Math.abs(Number(cell) - Number(expectedRows[i]![j])) < 0.011, `${cell} != ${expectedRows[i]![j]}`);
            else assert.equal(cell, expectedRows[i]![j]);
          }));
        } else assert.equal(actual, expected);
        if (flags.includes("-bbox")) assert.ok(actual.includes('<word xMin="190.286000" yMin="61.948000" xMax="216.732000" yMax="74.898000">Title</word>'), actual);
      });
    }
  }
  for (const rotation of [90, 180, 270] as const) {
    it(`crops displayed coordinates relative to CropBox (${rotation}, retained=${retained})`, async () => {
      const flags = ["-bbox-layout", "-cropbox", "-x", "100", "-y", "0", "-W", "200", "-H", "150"];
      const actual = await extract(report(rotation, false, true), flags, retained);
      let expected = await extract(report(0, false, true), flags, retained);
      if (rotation !== 180) expected = expected.replace('width="610.000000" height="160.000000"', 'width="160.000000" height="610.000000"');
      assert.equal(actual, expected);
      assert.ok(actual.includes(">Title</word>"));
      assert.ok(!actual.includes(">Right</word>"));
    });
  }
  for (const rotation of [-270, 450]) {
    it(`normalizes inherited rotation ${rotation} (retained=${retained})`, async () => {
      assert.equal(await extract(report(90, true, false, rotation), ["-layout"], retained), await extract(report(0), ["-layout"], retained));
    });
  }
  it(`uses inherited page rotation (retained=${retained})`, async () => {
    assert.equal(await extract(report(90, true), ["-layout"], retained), await extract(report(0), ["-layout"], retained));
  });
}

async function html(input: Uint8Array, flags: string[], retained: boolean) {
  const args = [...flags, "-i", "-stdout", "/input.pdf"];
  if (!retained) {
    const result = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
    assert.equal(result.exitCode, 0, result.stderr);
    return result.stdout;
  }
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input);
  const carrier = createCommandArguments(args), chunks: Uint8Array[] = [];
  const result = await createPdftohtmlCommand().execute({
    command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: fs,
    stdin: (async function* () {})(), signal: new AbortController().signal,
    stdout: { async write(bytes) { chunks.push(bytes.slice()); } },
    stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } },
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), input);
  assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []);
  return Buffer.concat(chunks).toString();
}

for (const retained of [false, true]) for (const flags of [["-xml"], ["-xml", "-zoom", "2", "-noroundcoord"], ["-s"], []]) {
  for (const rotation of [90, 180, 270] as const) it(`HTML displayed geometry matches upright page (${rotation}, ${flags}, retained=${retained})`, async () => {
    const output = await html(report(rotation), flags, retained);
    assert.equal(output, await html(report(0), flags, retained));
    // Native flowing HTML reads physical rows; positioned output retains logical order.
    const second = output.indexOf("Second line of the landscape page."), note = output.indexOf("Right side note");
    assert.ok(flags.length ? second < note : note < second);
  });
  it(`HTML normalizes inherited rotation (${flags}, retained=${retained})`, async () => {
    assert.equal(await html(report(90, true, false, 450), flags, retained), await html(report(0), flags, retained));
  });
  it(`HTML preserves links on rotated text (${flags}, retained=${retained})`, async () => {
    const doc = PdfDocument.load(report(90)), page = doc.getPage(0);
    dictSet(page.dict, "Annots", cosArray([cosDict({ Type: cosName("Annot"), Subtype: cosName("Link"),
      Rect: cosArray([60, 70, 90, 300].map(value => cosNumber(value))),
      A: cosDict({ S: cosName("URI"), URI: cosString("https://example.test/report") }) })]));
    const output = await html(doc.save(), flags, retained);
    assert.ok(output.includes('<a href="https://example.test/report">Landscape Report Title</a>'));
  });
}

// Recorded Poppler output for adjacent lines: composing turns never adds a paragraph.
// Large-gap controls preserve existing paragraph order; native reverses distant upward runs.
for (const retained of [false, true]) for (const matrix of ["1 0 0 1", "0 1 -1 0", "-1 0 0 -1", "0 -1 1 0"]) {
  for (const gap of [12, 50]) for (const raw of [false, true]) it(`preserves combined rotation spacing (${matrix}, gap=${gap}, raw=${raw}, retained=${retained})`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    dictSet(page.pageDict, "MediaBox", cosArray([-100, -100, 100, 100].map(value => cosNumber(value))));
    page.setRotation(90);
    const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica") }));
    dictSet(page.pageDict, "Resources", cosDict({ Font: cosDict({ F1: font }) }));
    page.setRawContentStream(`q ${matrix} 0 0 cm BT /F1 10 Tf 0 0 Td (FIRST WORD) Tj 0 -${gap} Td (SECOND LINE) Tj 0 ${gap + 120} Td (OUTSIDE) Tj ET Q`);
    const input = doc.save(), before = input.slice();
    assert.equal(await extract(input, raw ? ["-raw"] : [], retained),
      raw ? "FIRST WORD\nSECOND LINE\f" : `FIRST WORD${gap === 12 ? "\n" : "\n\n"}SECOND LINE\n\n\f`);
    assert.deepEqual(input, before);
  });
}
