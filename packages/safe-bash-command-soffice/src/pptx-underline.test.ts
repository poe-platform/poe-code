import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/${name}`, import.meta.url)));
const run = (text: string, properties = "", color = "") => `<a:r><a:rPr ${properties}>${color ? `<a:solidFill><a:srgbClr val="${color}"/></a:solidFill>` : ""}</a:rPr><a:t>${text}</a:t></a:r>`;
function deck(content: string, width = 300, size = 18, defaults = "") {
  return createStoredZipArchive({
    "ppt/slides/slide1.xml": encode(`<p:sld xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp><p:spPr><a:xfrm><a:off x="914400" y="914400"/><a:ext cx="${width * 12700}" cy="2540000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" wrap="square"/><a:p><a:pPr><a:defRPr sz="${size * 100}" ${defaults}><a:latin typeface="Arial"/></a:defRPr></a:pPr>${content}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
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
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
function near(actual: number, expected: number, tolerance = 0.003) {
  assert.ok(Math.abs(actual - expected) < tolerance, `${actual} should be ${expected}`);
}
type Display = Awaited<ReturnType<typeof convert>>;
function underline(display: Display, label: string, index = 0) {
  const text = display.glyphs.map(g => g.unicode).join("");
  const start = text.indexOf(label); assert.ok(start >= 0, text);
  const glyphs = display.glyphs.slice(start, start + label.length);
  const path = display.paths.filter(path => path.strokeColor)[index]; assert.ok(path, `missing underline for ${label}`);
  const points = path.segments.filter(s => s.kind === "move" || s.kind === "line");
  assert.equal(points.length, 2);
  near(points[0]!.x, glyphs[0]!.matrix[4]);
  near(points[1]!.x, glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth);
  near(points[0]!.y, points[1]!.y);
  assert.deepEqual(path.strokeColor, glyphs[0]!.color);
  return {offset: glyphs[0]!.matrix[5] - points[0]!.y, thickness: path.strokeWidth};
}
for (const route of ["command", "file"] as const) it(`underlines only the authored run against the supplied WASM PDF (${route})`, async () => {
  const plain = await convert(await fixture("pptx-run-plain.pptx"), route);
  const actual = await convert(await fixture("pptx-run-underline.pptx"), route);
  // @matbee/libreoffice-converter 2.7.2, LibreOffice WASM 24.8.8; no native oracle.
  const reference = PdfDocument.load(await fixture("pptx-run-underline-wasm.pdf")).getPage(0).evaluateDisplayList();
  assert.deepEqual(actual.glyphs, plain.glyphs, "decoration must not change text or adjacent runs");
  assert.equal(plain.paths.filter(p => p.strokeColor).length, 0);
  assert.equal(actual.paths.filter(p => p.strokeColor).length, 1);
  const expected = underline(reference, "Target"), result = underline(actual, "Target");
  near(result.offset, expected.offset, 0.05);
  near(result.thickness, expected.thickness, 0.02);
});
for (const size of [12, 24]) it(`splits a colored underline across wrapped lines at ${size}pt`, async () => {
  const actual = await convert(deck(run("Before ") + run("Target Second", 'u="sng"', "FF0000") + run(" After"), size * 4, size));
  assert.equal(actual.paths.filter(p => p.strokeColor).length, 2, "no trailing-space or plain-run underline");
  const first = underline(actual, "Target"), second = underline(actual, "Second", 1);
  near(first.offset, 2.013 * size / 18, 0.05);
  near(first.thickness, 0.992 * size / 18, 0.02);
  near(first.offset, second.offset);
  near(first.thickness, second.thickness);
  assert.equal(new Set(actual.glyphs.map(g => g.baselineY)).size, 4);
});
it("honors explicit u=none over paragraph underlining without changing the next run", async () => {
  const actual = await convert(deck(run("A") + run("B", 'u="none"') + run("C"), 300, 18, 'u="sng"'));
  assert.equal(actual.paths.filter(p => p.strokeColor).length, 2);
  underline(actual, "A"); underline(actual, "C", 1);
  const plain = await convert(deck(run("ABC", 'u="none"'), 300, 18, 'u="sng"'));
  assert.equal(plain.paths.filter(p => p.strokeColor).length, 0);
});
for (const failure of ["budget", "cancel", "invalid"] as const) it(`preserves source and existing output on underline ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck(run("Target", `u="${failure === "invalid" ? "x".repeat(100) : "sng"}"`)), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel underlined slide"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const convert = () => runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {
      filesystem: fs, signal: controller.signal, limits: failure === "budget" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "invalid") assert.equal((await convert()).exitCode, 1);
    else await assert.rejects(convert());
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally { await backing.destroy(); }
});
