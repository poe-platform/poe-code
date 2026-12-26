import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { RustWasmBash } from "./index.js";

test("native pdftohtml merges positioned paragraphs unless -nomerge or XML", { timeout: 10_000 }, async () => {
  const input = readFileSync(new URL("../tests/fixtures/pdftohtml-paragraphs.pdf", import.meta.url));
  const shell = new RustWasmBash({ cwd: "/", forceNative: true, limits: { maxOutputBytes: 2 * 1024 * 1024 }, files: {
    "/input.pdf": input, "/keep": "KEEP", "/report.html": "SENTINEL",
  } });
  try {
    for (const noMerge of [false, true]) {
      for (const mode of ["-s", "-xml"]) {
        const result = await shell.exec(`pdftohtml -q -i ${mode} -noframes ${noMerge ? "-nomerge" : ""} /input.pdf /report`);
        assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, "", ""]);
        assert.equal(shell._companion, null);
        const output = Buffer.from(await readFuseFile(shell.fs, mode === "-xml" ? "/report.xml" : "/report.html")).toString();
        const lines = output.split("\n").filter(line => /Line (one|two)/.test(line));
        // Recorded Poppler 26.12 geometry, break, and line-height for this fixture.
        if (mode === "-xml") {
          assert.equal(lines.length, 2);
          assert.ok(lines[0].includes('top="229" left="15"'));
          assert.ok(lines[1].includes('top="247" left="15"'));
          assert.ok(!output.includes("<br/>"));
        } else {
          assert.ok(lines[0].includes("top:229px;left:15px;"));
          assert.equal(lines.length, noMerge ? 2 : 1, output);
          if (noMerge) {
            assert.ok(lines[1].includes("top:247px;left:15px;"));
            assert.ok(!output.includes("line-height:"));
          } else {
            assert.ok(lines[0].includes("line-height:18px;"));
            assert.ok(lines[0].endsWith(">Line one<br/>Line two</p>"));
          }
        }
        assert.deepEqual(Buffer.from(await readFuseFile(shell.fs, "/input.pdf")), input);
        assert.equal(Buffer.from(await readFuseFile(shell.fs, "/keep")).toString(), "KEEP");
      }
    }
  } finally {
    await shell.dispose();
  }
});

test("native pdftohtml keeps a paragraph's line spacing uniform at each zoom", { timeout: 10_000 }, async () => {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Courier);
  const page = doc.addPage([200, 240]);
  for (const [text, y] of [["First", 80], ["Second", 68], ["Third", 56], ["Different gap", 43]]) {
    page.drawText(text, { x: 10, y, font, size: 12 });
  }
  const shell = new RustWasmBash({ cwd: "/", forceNative: true, files: { "/input.pdf": await doc.save({ useObjectStreams: false }) } });
  try {
    for (const zoom of [1, 1.5, 2]) {
      const result = await shell.exec(`pdftohtml -s -i -stdout -zoom ${zoom} /input.pdf`);
      assert.deepEqual([result.exitCode, result.stderr], [0, ""]);
      assert.equal(shell._companion, null);
      const paragraphs = result.stdout.split("\n").filter(line => line.includes("<p "));
      assert.equal(paragraphs.length, 2, result.stdout);
      assert.ok(paragraphs[0].includes(`line-height:${12 * zoom}px;`));
      assert.ok(paragraphs[0].endsWith(">First<br/>Second<br/>Third</p>"));
      assert.ok(paragraphs[1].endsWith(">Different gap</p>"));
      assert.ok(!paragraphs[1].includes("line-height:"));
    }
  } finally {
    await shell.dispose();
  }
});
