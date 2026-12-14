import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { formatCounter } from "./retained-docx-numbering.js";

type Route = "sync" | "async" | "file" | "command";
const encode = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-roman-boundary/${name}.docx`, import.meta.url)));
// Recorded LibreOffice WASM 24.8.8.0, @matbee/libreoffice-converter 2.7.2.
const cases = JSON.parse(readFileSync(new URL("./fixtures/docx-roman-boundary/wasm.json", import.meta.url), "utf8")) as {
  name: string; text: string; markers?: {offset: number; glyphs: [string, number, number, number][]}[];
}[];

async function convert(input: Uint8Array, route: Route, success = true) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    const diagnostic = "stderr" in result ? result.stderr : stderr;
    assert.equal(result.exitCode, success ? 0 : 1, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!success) {
      assert.ok(diagnostic.includes("Roman list number exceeds supported range"), diagnostic);
      assert.deepEqual(output, previous); return;
    }
    return PdfDocument.load(output);
  } finally { await fs.destroy(); }
}

for (const route of ["sync", "async", "file", "command"] as const) {
  for (const sample of cases) it(`renders recorded Roman labels: ${sample.name} (${route})`, async () => {
    const pdf = (await convert(fixture(sample.name), route))!;
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    // Ordinary-list indentation and separator spacing are outside this regression.
    assert.equal(glyphs.map(g => g.unicode).join("").split(" ").join(""), sample.text.split(" ").join(""));
    for (const marker of sample.markers ?? []) for (const [index, [char, x, y, size]] of marker.glyphs.entries()) {
      const glyph = glyphs[marker.offset + index]!;
      assert.equal(glyph.unicode, char);
      assert.equal(glyph.fontSize, size);
      // Existing font advances differ slightly from Writer's rounded advances.
      assert.ok(Math.abs(glyph.matrix[4] - x) < 0.3, `${char} x: ${glyph.matrix[4]} versus ${x}`);
      assert.ok(Math.abs(glyph.baselineY - y) < 0.2, `${char} baseline: ${glyph.baselineY} versus ${y}`);
      // Body citations use the unrounded script width, including the following
      // body glyph. Keep the absolute origin so a shifted anchor cannot hide drift.
      if (marker.glyphs[0]![3] === 7)
        assert.ok(Math.abs(glyph.matrix[4] - x) < 0.08, `${char} citation x: ${glyph.matrix[4]} versus ${x}`);
    }
  });
  for (const kind of ["footnote", "endnote", "list"] as const)
  for (const format of ["upperRoman", "lowerRoman"] as const) it(`bounds expanded ${kind} ${format} labels atomically (${route})`, async () => {
    const entries = readZipArchiveEntries(fixture(kind === "list" ? `list-format-boundary-${format}-4000` : `note-number-compose-${kind}-${format}-3999`));
    const part = kind === "list" ? "word/numbering.xml" : "word/document.xml";
    const start = kind === "list" ? '<w:start w:val="4000"/>' : '<w:numStart w:val="3999"/>';
    const replacement = kind === "list" ? '<w:start w:val="2147483647"/>' : '<w:numStart w:val="2147483647"/>';
    entries.set(part, encode(new TextDecoder().decode(entries.get(part)).replace(start, replacement)));
    await convert(createStoredZipArchive(Object.fromEntries(entries)), route, false);
  });
}

it("bounds Roman expansion by label size, including the subtractive remainder", () => {
  assert.equal(formatCounter(16384000, "upperRoman"), "M".repeat(16384));
  assert.equal(formatCounter(16382004, "lowerRoman"), "m".repeat(16382) + "iv");
  assert.throws(() => formatCounter(16383004, "lowerRoman"), /Roman list number exceeds supported range/);
  assert.throws(() => formatCounter(16384001, "upperRoman"), /Roman list number exceeds supported range/);
  assert.throws(() => formatCounter(Number.MAX_SAFE_INTEGER, "lowerRoman"), /Roman list number exceeds supported range/);
});
