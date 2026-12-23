import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

// The recorded LibreOffice WASM 24.8.8.0.0 output has one external URI
// over "Open reference". Unused package parts/styles were removed from the
// fixture. Citation navigation and exact pixel parity are separate.
const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-footnote-links/external.docx", import.meta.url)));
const uri = "https://example.com/reference";
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);

async function convert(source: Uint8Array, route: "command" | "async" | "file" = "command") {
  const backing = createMemoryFuseFileSystem(), original = source.slice(), files = new Map([["/input.docx", source]]);
  const fs = {...backing,
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", source);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(source, original);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), original);
    if (route !== "async") assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "async" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await backing.destroy();}
}

function linkedText(display: Awaited<ReturnType<typeof convert>>, target = uri) {
  return display.annotations.filter(link => link.uri === target).map(link => display.glyphs.filter(glyph => {
    const x = glyph.matrix[4] + glyph.advanceWidth / 2, y = glyph.baselineY;
    return x >= link.rect[0] && x < link.rect[2] && y >= link.rect[1] && y < link.rect[3];
  }).map(glyph => glyph.unicode).join(""));
}

for (const route of ["command", "async", "file"] as const) it(`keeps exactly the external footnote label clickable through ${route}`, async () => {
  const display = await convert(input, route);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Body before 1 Body afterDestination text1 Note before Open reference Note after");
  assert.deepEqual(display.annotations.filter(link => link.uri && !link.uri.startsWith("#")).map(link => link.uri), [uri]);
  assert.deepEqual(linkedText(display), ["Open reference"]);
});

it("retains one link per wrapped footnote line across authored style changes and unlinked gaps", async () => {
  const parts = readZipArchiveEntries(input);
  const text = decode(parts.get("word/footnotes.xml"));
  const start = text.indexOf('<w:hyperlink r:id="rIdAuditLink">'), end = text.indexOf("</w:hyperlink>", start) + "</w:hyperlink>".length;
  const label = "Open reference ".repeat(12).trim();
  const run = (text: string, properties = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  parts.set("word/footnotes.xml", encode(text.slice(0, start) + `<w:hyperlink r:id="rIdAuditLink">${run("Open ", '<w:b/><w:color w:val="123456"/>')}${run(label.slice(5), '<w:i/><w:u w:val="double"/>')}</w:hyperlink>${run(" GAP ")}<w:hyperlink r:id="rIdAuditLink">${run("Second")}</w:hyperlink>` + text.slice(end)));
  const display = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  const labels = linkedText(display);
  assert.ok(labels.length >= 3, "wrapped label and separate link have their own rectangles");
  assert.equal(labels.slice(0, -1).map(label => label.trim()).join(" "), label);
  assert.equal(labels.at(-1), "Second");
  assert.ok(display.annotations.filter(link => link.uri && !link.uri.startsWith("#")).every(link => link.uri === uri));
  const glyph = display.glyphs.find(glyph => glyph.unicode === "O" && glyph.baselineY < 200)!;
  assert.deepEqual(glyph.color, {r: 0x12 / 255, g: 0x34 / 255, b: 0x56 / 255});
});

it("keeps a shaped footnote label clickable with a streamed UTF-8 URI", async () => {
  const parts = readZipArchiveEntries(input), target = "https://example.com/" + "é".repeat(17000) + "?a=1&b=2";
  parts.set("word/_rels/footnotes.xml.rels", encode(decode(parts.get("word/_rels/footnotes.xml.rels")).replace(uri, target.replaceAll("&", "&amp;"))));
  parts.set("word/footnotes.xml", encode(decode(parts.get("word/footnotes.xml")).replace("Open reference", "Open שָׁלוֹם reference")));
  const display = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.deepEqual(display.annotations.filter(link => link.uri && !link.uri.startsWith("#")).map(link => link.uri), [target]);
  const label = linkedText(display, target)[0]!;
  assert.ok(label.startsWith("Open ") && label.endsWith(" reference"), label);
  assert.ok(label.includes("ש") && label.includes("ם"), label);
});

it("keeps adjacent footnote destinations separate", async () => {
  const parts = readZipArchiveEntries(input), target = "https://example.com/second";
  parts.set("word/_rels/footnotes.xml.rels", encode(decode(parts.get("word/_rels/footnotes.xml.rels")).replace("</Relationships>", `<Relationship Id="second" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="${target}" TargetMode="External"/></Relationships>`)));
  parts.set("word/footnotes.xml", encode(decode(parts.get("word/footnotes.xml")).replace("</w:hyperlink>", '</w:hyperlink><w:hyperlink r:id="second"><w:r><w:t>Second</w:t></w:r></w:hyperlink>')));
  const display = await convert(createStoredZipArchive(Object.fromEntries(parts)));
  assert.deepEqual(display.annotations.filter(link => link.uri && !link.uri.startsWith("#")).map(link => link.uri), [uri, target]);
  assert.deepEqual(linkedText(display), ["Open reference"]);
  assert.deepEqual(linkedText(display, target), ["Second"]);
});

for (const mode of ["output limit", "cancellation"] as const) it(`preserves prior output and closes storage on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), handles = new Set<unknown>();
  const previous = encode("previous PDF");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {
      if (mode === "cancellation") controller.abort();
      return backing.publish!(...args);
    }
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      limits: mode === "output limit" ? {maxOutputBytes: 100} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    }), mode === "output limit" ? {message: "Output byte limit exceeded"} : {name: "AbortError"});
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await backing.destroy();}
});
