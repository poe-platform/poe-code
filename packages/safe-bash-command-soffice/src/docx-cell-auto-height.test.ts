import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCliSync, runSofficeFileCli, runSofficeCli} from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load((route === "sync" || route === "bytes") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) <= 0.055, `${actual} != ${expected}`);
// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2: source fixtures and
// compact semantic results; no reference converter runs in tests.
const cases = JSON.parse(await readFile(new URL("./fixtures/docx-cell-auto-height/reference.json", import.meta.url), "utf8")) as {name: string; baselines: number[]; following: number; height: number; sizes: number[]}[];
// Keep both renderers exhaustive; the file and byte SDKs share the retained renderer.
for (const route of ["command", "file", "bytes", "sync"]) for (const expected of cases.filter(expected =>
  route === "command" || route === "sync" ||
  ["table-height-reduced-arial-12", "mixed-lines"].includes(expected.name)))
  it(`matches automatic cell height (${route}, ${expected.name})`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-auto-height/${expected.name}.docx`, import.meta.url)));
    const {glyphs, paths} = await convert(input, route);
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(text, "Before X After".repeat(expected.baselines.length) + "Second body paragraph.");
    const rectangles = paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    const top = Math.max(...rectangles.map(rect => rect.y + rect.height));
    const starts = glyphs.filter(g => g.unicode === "B");
    assert.equal(starts.length, expected.baselines.length);
    starts.forEach((glyph, index) => near(top - glyph.baselineY, expected.baselines[index]! - 72));
    // The legacy sync renderer retains its independent 3pt after-table gap.
    near(top - glyphs[text.indexOf("Second")]!.baselineY, expected.following - 72 + (route === "sync" ? 3 : 0));
    near(Math.max(...rectangles.map(rect => rect.height)), expected.height);
    assert.deepEqual(glyphs.filter(g => ["B", "X", "S"].includes(g.unicode)).map(g => g.fontSize), expected.sizes);
  });
