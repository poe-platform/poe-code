import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import references from "./fixtures/docx-cell-patterned-junctions.json" with {type: "json"};

// Matbee LibreOffice WASM 2.7.2: dotted and dashed recordings have identical
// geometry and text origins at all three widths, row counts and table defaults.
// Compare painted coverage and continuous phase, not path order or row splits.
for (const style of ["dotted", "dashed"] as const)
for (const mode of ["sync", "bytes", "file", "command"] as const)
for (const expected of references.filter(sample => mode === "sync" || mode === "command" || sample.size === 16 && sample.rows === 2))
it(`joins repeated ${style} cell borders ${expected.base}-${expected.size}-${expected.rows} (${mode})`, async () => {
  const sides = ["top", "right", "bottom", "left"];
  const tableBorders = [...sides, "insideH", "insideV"].map(edge => `<w:${edge} w:val="${expected.base}" w:sz="4" w:color="006699"/>`).join("");
  const cellBorders = sides.map(edge => `<w:${edge} w:val="${style}" w:sz="${expected.size}" w:color="CC3300"/>`).join("");
  const row = `<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>${["Ab12", "Control"].map((text, column) => `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="2400"/><w:tcMar>${sides.map(side => `<w:${side} w:w="100" w:type="dxa"/>`).join("")}</w:tcMar>${column ? "" : `<w:tcBorders>${cellBorders}</w:tcBorders>`}</w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p></w:tc>`).join("")}</w:tr>`;
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="4800"/><w:tblLayout w:type="fixed"/><w:tblBorders>${tableBorders}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${row.repeat(expected.rows)}</w:tbl><w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
  const original = input.slice(), files = new Map([["/doc.docx", input]]), fs = createMemoryFuseFileSystem();
  let output: Uint8Array;
  try {
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "bytes" ? await runSofficeCli(args, files)
      : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    output = mode === "sync" || mode === "bytes" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf");
    assert.deepEqual(files.get("/doc.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/doc.docx"), original);
  } finally { await fs.destroy(); }
  const display = PdfDocument.load(output).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Ab12Control".repeat(expected.rows));
  assert.ok(display.glyphs.every(g => g.fontSize === 12));
  display.glyphs.filter(g => g.unicode === "A" || g.unicode === "C").forEach((glyph, i) => {
    assert.ok(Math.abs(glyph.matrix[4] - expected.textOrigins[i]![0]!) < 0.15, "cell text X clearance");
    assert.ok(Math.abs(792 - glyph.baselineY - expected.textOrigins[i]![1]!) < 0.002, "cell text Y clearance");
  });
  const actual = display.paths.filter(path => path.strokeColor).map(path => {
    const [a, b] = path.segments;
    assert.ok(a?.kind === "move" && b?.kind === "line");
    assert.equal(path.segments.length, 2);
    return {bounds: [Math.min(a.x, b.x), 792 - Math.max(a.y, b.y), Math.max(a.x, b.x), 792 - Math.min(a.y, b.y)],
      width: path.strokeWidth, color: [path.strokeColor!.r, path.strokeColor!.g, path.strokeColor!.b].map(c => Math.round(c * 255)),
      dash: path.dashArray ?? [], phase: path.dashPhase ?? 0};
  });
  const remaining = new Set(actual);
  for (const target of expected.paths) {
    const axis = target.bounds[0] === target.bounds[2] ? 1 : 0;
    const segments = actual.filter(path => path.width === target.width && path.color.join() === target.color.join() && Math.abs(path.bounds[1 - axis]! - target.bounds[1 - axis]!) <= 0.051
      && Math.abs(path.bounds[3 - axis]! - target.bounds[3 - axis]!) <= 0.051).sort((a, b) => a.bounds[axis]! - b.bounds[axis]!);
    assert.ok(segments.length, `missing reference stroke ${JSON.stringify(target)}`);
    assert.ok(Math.abs(segments[0]!.bounds[axis]! - target.bounds[axis]!) <= 0.051, "stroke start");
    assert.ok(Math.abs(segments.at(-1)!.bounds[axis + 2]! - target.bounds[axis + 2]!) <= 0.051, "stroke end");
    for (const [i, segment] of segments.entries()) {
      assert.ok(remaining.delete(segment), "each segment belongs to one reference stroke");
      assert.equal(segment.width, target.width);
      assert.deepEqual(segment.color, target.color);
      assert.deepEqual(segment.dash, target.patterned ? style === "dotted" ? [0.5, 1] : [8, 2.5] : []);
      if (i) assert.equal(segment.bounds[axis], segments[i - 1]!.bounds[axis + 2], "no gaps or duplicate paint between rows");
      assert.ok(Math.abs(segment.phase - (target.patterned ? (segment.bounds[axis]! - segments[0]!.bounds[axis]!) % (style === "dotted" ? 1.5 : 10.5) : 0)) < 0.002, "continuous dash phase from the trimmed start");
    }
  }
  assert.equal(remaining.size, 0, "no extra strokes");
});
