import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const document = (controls: string, text = "Page marker") => encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}${controls}\margl1440\margr1440\margt1440\margb1440\headery720\footery720\f0\fs24 \pard ${text}\par}`);

for (const mode of ["command", "file", "async", "sync"] as const) {
  async function convert(controls: string, text = "Page marker", invalid = false) {
    const source = document(controls, text), previous = encode("existing destination");
    const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
    let output: Uint8Array, diagnostic = "", exitCode: number;
    if (mode === "async" || mode === "sync") {
      const files = new Map([["/input.rtf", source], ["/input.pdf", previous]]);
      const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
      exitCode = result.exitCode; diagnostic = result.stderr;
      assert.deepEqual(files.get("/input.rtf"), source);
      output = files.get("/input.pdf")!;
    } else {
      const fs = createMemoryFuseFileSystem();
      await writeFuseFile(fs, "/input.rtf", source);
      await writeFuseFile(fs, "/input.pdf", previous);
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }};
      const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
        stdin: toByteSource(""), stdout, stderr
      });
      exitCode = result.exitCode;
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), source);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
      output = await readFuseFile(fs, "/input.pdf");
    }
    if (invalid) {
      assert.notEqual(exitCode, 0);
      assert.ok(diagnostic.includes("Invalid RTF page dimension"), diagnostic);
      assert.deepEqual(output, previous);
      return;
    }
    assert.equal(exitCode, 0, diagnostic);
    return PdfDocument.load(output);
  }

  // Letter/A4/landscape inputs and PDF geometry recorded from LibreOffice WASM 24.8.8.
  // A4's reference MediaBox is 595.304 x 841.890 pt (rounded metric paper size).
  for (const [name, controls, width, height] of [
    ["Letter", String.raw`\paperw12240\paperh15840`, 612, 792],
    ["A4", String.raw`\paperw11906\paperh16838`, 595.3, 841.9],
    ["landscape", String.raw`\paperw15840\paperh12240\landscape`, 792, 612],
    ["defaults", "", 612, 792],
    ["custom fractional", String.raw`\paperw10081\paperh7203`, 504.05, 360.15],
    ["width only", String.raw`\paperw10080`, 504, 792],
    ["height only", String.raw`\paperh10080`, 612, 504],
    ["maximum", String.raw`\paperw288000\paperh288000`, 14400, 14400],
    ["hidden controls", String.raw`{\*\unknown\paperw0\paperh9000\landscape}`, 612, 792],
    ["landscape before dimensions", String.raw`\landscape\paperw15840\paperh12240`, 792, 612],
    ["landscape preserves authored axes", String.raw`\paperw10080\paperh14400\landscape`, 504, 720],
    ["section dimensions override document defaults", String.raw`\paperw10080\paperh14400\sectd\pgwsxn15840\pghsxn12240\lndscpsxn`, 792, 612]
  ] as const) if (mode === "command" || mode === "sync" || name === "landscape") it(`honors RTF ${name} paper and margins (${mode})`, async () => {
    const pdf = (await convert(controls))!, page = pdf.extractPages()[0]!;
    assert.equal(pdf.pageCount, 1);
    assert.deepEqual([page.width, page.height], [width, height]);
    assert.equal(pdf.extractText().trim(), "Page marker");
    const glyph = pdf.getPage(0).evaluateDisplayList().glyphs[0]!;
    assert.equal(glyph.matrix[4], 72.1);
    assert.ok(Math.abs(height - glyph.matrix[5] - 83.25) < 1, "preserves the one-inch top margin and text baseline");
  });

  if (mode === "command" || mode === "sync") it(`uses authored RTF geometry on explicit and automatic pages (${mode})`, async () => {
    const pdf = (await convert(String.raw`\paperw4800\paperh4200`, "word ".repeat(16) + String.raw`\page Last page`))!;
    assert.ok(pdf.pageCount > 2);
    for (const [index, page] of pdf.extractPages().entries()) {
      assert.deepEqual([page.width, page.height], [240, 210]);
      const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
      assert.ok(glyphs.every(glyph => glyph.matrix[4] >= 72 && glyph.matrix[4] < 168));
      assert.ok(glyphs.every(glyph => glyph.matrix[5] >= 72 && glyph.matrix[5] < 138));
    }
    assert.equal(pdf.getPage(pdf.pageCount - 1).extractText().trim(), "Last page");
    assert.equal(pdf.extractText().split("word").length - 1, 16);
  });

  if (mode === "command" || mode === "sync") it(`preserves authored RTF paper on empty pages (${mode})`, async () => {
    const pdf = (await convert(String.raw`\paperw10080\paperh7200`, ""))!;
    assert.equal(pdf.pageCount, 1);
    const page = pdf.extractPages()[0]!;
    assert.deepEqual([page.width, page.height], [504, 360]);
  });

  for (const dimension of ["paperw", "paperh", "pgwsxn", "pghsxn"]) for (const value of ["", "0", "-1", "288001", "9007199254740992", "9".repeat(320)])
    if (mode === "command" || mode === "sync" || dimension === "paperw" && value === "0") it(`rejects invalid RTF ${dimension} ${value.slice(0, 20)} atomically (${mode})`, async () => {
      await convert(`\\${dimension}${value}`, "Page marker", true);
    });
}

it("keeps retained RTF dimensions separate across inputs, empty documents and repeated sources", async () => {
  const fs = createMemoryFuseFileSystem();
  const inputs = [
    ["wide", String.raw`\paperw15840\paperh12240\landscape`, 792, 612, "Page marker"],
    ["empty", String.raw`\paperw10080\paperh7200`, 504, 360, ""],
    ["default", "", 612, 792, "Page marker"]
  ] as const;
  for (const [name, controls, , , text] of inputs) await writeFuseFile(fs, `/${name}.rtf`, document(controls, text));
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/wide.rtf", "/empty.rtf", "/default.rtf", "/wide.rtf"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}
  });
  assert.equal(result.exitCode, 0);
  for (const [name, controls, width, height, text] of inputs) {
    const pdf = PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`)), page = pdf.extractPages()[0]!;
    assert.deepEqual([page.width, page.height], [width, height]);
    assert.equal(pdf.extractText().trim(), text);
    assert.deepEqual(await readFuseFile(fs, `/${name}.rtf`), document(controls, text));
  }
});
