import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument, type PdfPlacedGlyph } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/superscript/${name}`, import.meta.url)));
const run = (text: string, baseline?: number) => `<a:r><a:rPr${baseline === undefined ? "" : ` baseline="${baseline}"`}/><a:t>${text}</a:t></a:r>`;
function deck(content: string, size = 18, width = 300, baseline = 0) {
  return createStoredZipArchive({
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${Math.round(width * 12700)}" cy="2540000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" wrap="square"/><a:p><a:pPr><a:defRPr sz="${size * 100}" baseline="${baseline}"><a:latin typeface="Arial"/></a:defRPr></a:pPr>${content}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}
async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally { await fs.destroy(); }
}
function label(glyphs: readonly PdfPlacedGlyph[], text: string) {
  const offset = glyphs.map(glyph => glyph.unicode).join("").indexOf(text);
  assert.ok(offset >= 0, `missing extractable ${text}`);
  return glyphs.slice(offset, offset + text.length);
}
function near(actual: number, expected: number, tolerance = 0.001) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
for (const route of ["command", "file"] as const) it(`preserves the supplied superscript run relative to the WASM PDF (${route})`, async () => {
  const plain = await convert(await fixture("../pptx-run-plain.pptx"), route);
  const actual = await convert(await fixture("superscript.pptx"), route);
  // Supplied @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8 output.
  const reference = PdfDocument.load(await fixture("wasm.pdf")).getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "Before Target After");
  assert.ok(plain.every(g => g.fontSize === 18 && g.baselineY === plain[0]!.baselineY));
  for (const text of ["Before", "After"]) {
    assert.ok(label(actual, text).every(g => g.fontSize === 18 && g.baselineY === plain[0]!.baselineY));
  }
  const target = label(actual, "Target"), expected = label(reference, "Target");
  near(target[0]!.fontSize, expected[0]!.fontSize, 0.05);
  near(target[0]!.baselineY - actual[0]!.baselineY, expected[0]!.baselineY - reference[0]!.baselineY, 0.05);
  assert.ok(label(actual, "After")[0]!.matrix[4] < label(plain, "After")[0]!.matrix[4] - 15);
});
for (const size of [12, 24]) for (const baseline of [20000, 30000]) it(`scales run size, displacement and advances at ${size}pt / ${baseline}`, async () => {
  const actual = await convert(deck(run("Before") + run("Target", baseline) + run("After", 0), size));
  const normal = label(actual, "Before"), raised = label(actual, "Target"), after = label(actual, "After");
  near(raised[0]!.fontSize, size * 0.58);
  near(raised[0]!.baselineY - normal[0]!.baselineY, size * baseline / 100000);
  near(after[0]!.baselineY, normal[0]!.baselineY);
  near(after[0]!.fontSize, size);
  near(raised[0]!.matrix[4], normal.at(-1)!.matrix[4] + normal.at(-1)!.advanceWidth);
  near(after[0]!.matrix[4], raised.at(-1)!.matrix[4] + raised.at(-1)!.advanceWidth);
});
it("resets an inherited paragraph baseline for one run without leaking into adjacent runs", async () => {
  const actual = await convert(deck(run("Up") + run("Normal", 0) + run("Again"), 24, 300, 30000));
  near(label(actual, "Normal")[0]!.fontSize, 24);
  near(label(actual, "Up")[0]!.fontSize, 24 * 0.58);
  near(label(actual, "Again")[0]!.baselineY, actual[0]!.baselineY);
  near(actual[0]!.baselineY - label(actual, "Normal")[0]!.baselineY, 7.2);
});
it("wraps with reduced glyph advances while keeping the normal line baseline", async () => {
  const content = (baseline: number) => run("Before ") + run("Target", baseline) + run(" After");
  const plain = await convert(deck(content(0))), raised = await convert(deck(content(30000)));
  const end = (glyphs: readonly PdfPlacedGlyph[]) => glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth - glyphs[0]!.matrix[4];
  const width = (end(plain) + end(raised)) / 2;
  const wrapped = await convert(deck(content(0), 18, width)), fits = await convert(deck(content(30000), 18, width));
  assert.ok(label(wrapped, "After")[0]!.baselineY < wrapped[0]!.baselineY);
  near(label(fits, "After")[0]!.baselineY, fits[0]!.baselineY);
});
for (const failure of ["budget", "cancel"] as const) it(`preserves source and existing output on superscript ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), input = deck(run("Target", 30000)), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel superscript slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
