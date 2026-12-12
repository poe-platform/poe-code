import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";

for (const mode of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"]) {
  for (const variant of ["plain", "underline", "underline-off"]) it(`preserves authored ${kind} ${variant} (${mode})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-note-underline/docx-note-character-next-${kind}-${variant}.docx`, import.meta.url)));
    const fs = createMemoryFuseFileSystem(), files = new Map([["/doc.docx", input]]);
    await writeFuseFile(fs, "/doc.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "sync" ? files.get("/doc.docx") : await readFuseFile(fs, "/doc.docx"), input);
    const pdf = PdfDocument.load(mode === "sync" ? files.get("/doc.pdf")! : await readFuseFile(fs, "/doc.pdf"));
    const {glyphs, paths} = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList();
    const text = glyphs.map(g => g.unicode).join("");
    assert.ok(text.includes("Before MARKER after"), text);
    assert.ok(text.includes("Second body paragraph."), text);
    const start = text.indexOf("MARKER"), marker = glyphs.slice(start, start + 6);
    const strokes = paths.filter(p => p.segments.length === 2 && p.segments[0]?.kind === "move" && p.segments[1]?.kind === "line" && Math.abs(p.segments[0].y - marker[0]!.baselineY) < 3);
    assert.equal(strokes.length, variant === "underline" ? 1 : 0);
    if (variant === "underline") {
      const stroke = strokes[0]!, left = stroke.segments[0]!, right = stroke.segments[1]!;
      assert.ok(left.kind === "move" && right.kind === "line");
      // Recorded LibreOffice WASM 24.8.8 / converter 2.7.2: MARKER only,
      // 51.3pt extent, 1.3pt below the baseline, 0.6pt stroke in both note kinds.
      assert.ok(Math.abs(left.x - marker[0]!.matrix[4]) < 0.01);
      assert.ok(Math.abs(right.x - left.x - 51.3) < 0.1);
      assert.ok(Math.abs(left.y - marker[0]!.baselineY + 1.3) < 0.01);
      assert.ok(Math.abs(stroke.strokeWidth - 0.6) < 0.01);
    }
  });
}
