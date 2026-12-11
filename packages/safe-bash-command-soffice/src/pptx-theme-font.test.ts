import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const latin = (family: string) => `<a:latin typeface="${family}"/>`;
const defaults = (family: string, level = 1) => `<a:lvl${level}pPr><a:defRPr>${latin(family)}</a:defRPr></a:lvl${level}pPr>`;
const rel = (type: string, target: string) => `<Relationships><Relationship Id="r1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/></Relationships>`;
const ph = (type = "body", idx = "7") => `<p:nvSpPr><p:nvPr><p:ph type="${type}" idx="${idx}"/></p:nvPr></p:nvSpPr>`;
const run = (text: string, family = "", emphasis = "") => `<a:r><a:rPr sz="2400" ${emphasis}>${family ? latin(family) : ""}</a:rPr><a:t>${text}</a:t></a:r>`;

async function convert(input: Uint8Array, route: "command" | "file" = "command") {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.pptx", input);
    let stderr = "";
    const args = ["--headless", "--convert-to", "pdf", "/input.pptx"];
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
for (const route of ["command", "file"] as const) it(`matches the supplied inherited-font slide to explicit Calibri and WASM metrics (${route})`, async () => {
  const original = new Uint8Array(await readFile(new URL("./fixtures/pptx-theme-font.pptx", import.meta.url)));
  const glyphs = await convert(original, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "Font style marker");
  assert.ok(glyphs.every(g => g.fontName?.endsWith("Carlito-Regular")));
  // Supplied LibreOffice WASM PDF: x=131.131, width=169.480, size=24.009pt.
  assert.ok(Math.abs(glyphs[0]!.matrix[4] - 131.131) < 0.3);
  assert.ok(Math.abs(glyphs.at(-1)!.matrix[4] + glyphs.at(-1)!.advanceWidth - glyphs[0]!.matrix[4] - 169.480) < 0.3);
  for (const family of ["Calibri", "Arial"]) {
    const entries = readZipArchiveEntries(original), path = "ppt/slides/slide1.xml";
    entries.set(path, encode(new TextDecoder().decode(entries.get(path)!).replace('<a:rPr sz="2400"/>', `<a:rPr sz="2400">${latin(family)}</a:rPr>`)));
    const control = await convert(createStoredZipArchive(Object.fromEntries(entries)), route);
    if (family === "Calibri") assert.deepEqual(glyphs, control);
    else {
      assert.ok(control.every(g => g.fontName === "Helvetica"));
      assert.ok(Math.abs(control[0]!.matrix[4] - 123.222) < 0.3);
    }
  }
});

function deck(source: string, reference = "+mn-lt", minor = "Calibri", major = "Arial", level = 0) {
  const selected = (name: string) => source === name ? reference : "Arial";
  return createStoredZipArchive({
    "ppt/presentation.xml": encode(`<p:presentation><p:defaultTextStyle>${source === "default-paragraph" ? `<a:defPPr><a:defRPr>${latin(reference)}</a:defRPr></a:defPPr>` : defaults(selected("presentation"), level + 1)}</p:defaultTextStyle></p:presentation>`),
    "ppt/slides/_rels/slide1.xml.rels": encode(rel("slideLayout", "../slideLayouts/layout.xml")),
    "ppt/slideLayouts/_rels/layout.xml.rels": encode(rel("slideMaster", "../slideMasters/master.xml")),
    "ppt/slideMasters/_rels/master.xml.rels": encode(rel("theme", "../theme/selected.xml")),
    "ppt/theme/selected.xml": encode(`<a:theme><a:themeElements><a:fontScheme><a:majorFont>${latin(major)}</a:majorFont><a:minorFont>${latin(minor)}</a:minorFont></a:fontScheme></a:themeElements></a:theme>`),
    // An unrelated theme must never be selected by filename.
    "ppt/theme/theme1.xml": encode(`<a:theme><a:themeElements><a:fontScheme><a:minorFont>${latin("Arial")}</a:minorFont></a:fontScheme></a:themeElements></a:theme>`),
    "ppt/slideMasters/master.xml": encode(`<p:sldMaster><p:cSld><p:spTree><p:sp>${ph("body", "99")}<p:txBody><a:lstStyle>${source === "master-placeholder" ? defaults(reference, level + 1) : ""}</a:lstStyle><a:p><a:pPr lvl="${level}"><a:defRPr>${source === "master-paragraph" ? latin(reference) : ""}</a:defRPr></a:pPr></a:p></p:txBody></p:sp></p:spTree></p:cSld><p:txStyles><p:bodyStyle>${source === "master" ? defaults(reference, level + 1) : ""}</p:bodyStyle><p:otherStyle>${source === "other" ? defaults(reference, level + 1) : ""}</p:otherStyle><p:titleStyle>${source === "title" ? defaults(reference, level + 1) : ""}</p:titleStyle></p:txStyles></p:sldMaster>`),
    "ppt/slideLayouts/layout.xml": encode(`<p:sldLayout><p:cSld><p:spTree><p:sp>${ph()}<p:txBody><a:lstStyle>${source === "layout" ? defaults(reference, level + 1) : ""}</a:lstStyle><a:p><a:pPr lvl="${level}"><a:defRPr>${source === "layout-paragraph" ? latin(reference) : ""}</a:defRPr></a:pPr></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sldLayout>`),
    "ppt/slides/slide1.xml": encode(`<p:sld><p:cSld><p:spTree><p:sp>${source === "other" ? "" : ph(source === "title" ? "title" : "body", source === "title" ? "8" : "7")}<p:spPr><a:xfrm><a:off x="1270000" y="1270000"/><a:ext cx="5080000" cy="1270000"/></a:xfrm></p:spPr>${source === "font-reference" ? '<p:style><a:fontRef idx="minor"/></p:style>' : ""}<p:txBody><a:bodyPr wrap="none"/><a:lstStyle>${source === "shape" ? defaults(reference, level + 1) : ""}</a:lstStyle><a:p><a:pPr lvl="${level}"><a:defRPr b="1" i="1"><a:solidFill><a:srgbClr val="0000FF"/></a:solidFill>${source === "paragraph" ? latin(reference) : ""}</a:defRPr></a:pPr>${run("A", source === "run" ? reference : "")}${run("R", "Arial", 'b="0" i="0"')}${run("B", source === "run" ? reference : "")}</a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`)
  });
}
for (const source of ["presentation", "default-paragraph", "master", "other", "title", "master-placeholder", "master-paragraph", "layout", "layout-paragraph", "shape", "paragraph", "font-reference", "run"])
  it(`resolves the ${source} Latin font while preserving direct overrides, color, size and emphasis`, async () => {
    const glyphs = await convert(deck(source));
    assert.equal(glyphs.map(g => g.unicode).join(""), "ARB");
    assert.deepEqual(glyphs.map(g => g.fontName?.split("+").at(-1)), ["Carlito-BoldItalic", "Helvetica", "Carlito-BoldItalic"]);
    assert.ok(glyphs.every(g => g.fontSize === 24));
    assert.ok(glyphs.every(g => g.color.b === 1 && g.color.r === 0 && g.color.g === 0));
  });
for (const [reference, minor, major, expected] of [
  ["+mn-lt", "Arial", "Calibri", "Helvetica-BoldOblique"],
  ["+mj-lt", "Arial", "Calibri", "Carlito-BoldItalic"],
  ["+mj-lt", "Calibri", "Arial", "Helvetica-BoldOblique"],
  ["+mn-lt", "", "Arial", "Helvetica-BoldOblique"]
]) it(`resolves ${reference} against minor=${minor}, major=${major} without assuming Calibri`, async () => {
  const glyphs = await convert(deck("presentation", reference, minor, major, 2));
  assert.deepEqual(glyphs.map(g => g.fontName?.split("+").at(-1)), [expected, "Helvetica", expected]);
});
it("selects the paragraph's list level", async () => {
  const glyphs = await convert(deck("layout", "+mn-lt", "Calibri", "Arial", 8));
  assert.ok(glyphs[0]!.fontName?.endsWith("Carlito-BoldItalic"));
});
for (const failure of ["budget", "cancel", "oversized-font"] as const) it(`preserves themed source and existing output on ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = deck("presentation", "+mn-lt", failure === "oversized-font" ? "X".repeat(1025) : "Calibri"), previous = encode("previous PDF");
  const fs = {...backing, async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
    if (failure === "cancel") controller.abort(new Error("cancel theme font"));
    return backing.publish!(...args);
  }};
  try {
    await writeFuseFile(fs, "/input.pptx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const convert = () => runSofficeFileCli(["--convert-to", "pdf", "/input.pptx"], {filesystem: fs, signal: controller.signal,
      limits: failure === "budget" ? {maxOutputBytes: 8} : {}, stdout: {async write() {}}, stderr: {async write() {}}});
    if (failure === "oversized-font") assert.equal((await convert()).exitCode, 1); else await assert.rejects(convert());
    assert.deepEqual(await readFuseFile(fs, "/input.pptx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.pptx"]);
  } finally {await backing.destroy();}
});
