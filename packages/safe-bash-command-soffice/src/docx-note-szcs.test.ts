import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createQuotaFuseFileSystem} from "@poe-code/safe-fs/fs/quota";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-note-szcs/wasm.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/docx-note-szcs/${name}.docx`, import.meta.url)));
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), backing = createMemoryFuseFileSystem();
  const fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const streams = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...streams})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...streams});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs;
  } finally {await fs.destroy(); await backing.destroy();}
}

// Recorded LibreOffice WASM 24.8.8.0.0, converter 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. All three controls have identical glyphs.
for (const route of ["command", "file", "async", "sync"] as const)
for (const kind of ["footnote", "endnote"] as const)
it(`preserves Latin ${kind} glyphs with dormant complex size (${route})`, async () => {
  const control = await convert(await fixture(`script-context-reduced-${kind}-latin`), route);
  for (const name of [`note-ctl-gate-${kind}-szCs`, `script-context-next-${kind}-latin`]) {
    const glyphs = await convert(await fixture(name), route);
    assert.deepEqual(glyphs, control, "fonts, sizes, outlines, origins, colors and labels are unchanged");
  }
  const expected = reference[kind];
  assert.equal(control.map(g => g.unicode).join(""), expected.map(g => g.char).join(""));
  const first = expected.map(g => g.char).join("").indexOf(`${kind === "footnote" ? "1" : "i"}Before`);
  assert.ok(first > 0);
  for (const [i, glyph] of control.entries()) {
    if (i < first) continue;
    const recorded = expected[i]!;
    assert.equal(glyph.fontSize, recorded.size);
    assert.ok(glyph.fontName.endsWith(recorded.font));
    assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b], recorded.color);
    assert.ok(Math.abs(glyph.matrix[4] - recorded.origin[0]!) < 0.25, `glyph ${i} x`);
    assert.ok(Math.abs(glyph.matrix[5] - (792 - recorded.origin[1]!)) < 0.15, `glyph ${i} y`);
  }
});

function note(kind: "footnote" | "endnote", properties = "", styles = "", text = "ABC") {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Body</w:t></w:r><w:r><w:${kind}Reference w:id="1"/></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}s" Target="${kind}s.xml"/></Relationships>`,
    [`word/${kind}s.xml`]: `<w:${kind}s xmlns:w="${w}"><w:${kind} w:id="1"><w:p><w:pPr><w:pStyle w:val="Note"/></w:pPr><w:r><w:${kind}Ref/></w:r><w:r><w:rPr>${properties}</w:rPr><w:t>${text}</w:t></w:r></w:p></w:${kind}></w:${kind}s>`,
    "word/styles.xml": `<w:styles xmlns:w="${w}"><w:style w:type="paragraph" w:styleId="Normal" w:default="1"><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/></w:rPr></w:style>${styles}</w:styles>`
  }).map(([name, xml]) => [name, new TextEncoder().encode(xml)])));
}
for (const route of ["command", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const source of ["defaults", "paragraph", "character", "reset"] as const)
it(`keeps inherited ${source} complex size dormant in Latin ${kind} (${route})`, async () => {
  const styles = (property: string) => source === "defaults" ? `<w:docDefaults><w:rPrDefault><w:rPr>${property}</w:rPr></w:rPrDefault></w:docDefaults>`
    : `<w:style w:type="${source === "paragraph" ? "paragraph" : "character"}" w:styleId="Base"><w:rPr>${property}</w:rPr></w:style><w:style w:type="${source === "paragraph" ? "paragraph" : "character"}" w:styleId="Note"><w:basedOn w:val="Base"/></w:style>`;
  const properties = source === "character" || source === "reset" ? '<w:rStyle w:val="Note"/>' : "";
  const control = await convert(note(kind, properties, styles("")), route);
  assert.deepEqual(await convert(note(kind, properties + (source === "reset" ? '<w:szCs w:val="24"/>' : ""), styles('<w:szCs w:val="48"/>')), route), control);
  const western = await convert(note(kind, properties + '<w:sz w:val="36"/>', styles('<w:szCs w:val="48"/>')), route);
  assert.deepEqual(western.slice(-3).map(g => g.fontSize), [18, 18, 18]);
});

for (const route of ["async", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
for (const [text, property] of [["אבג", '<w:szCs w:val="48"/>'], ["سلام", '<w:szCs w:val="48"/>'], ["ABC", '<w:szCs w:val="48"/><w:cs/>'], ["אבג", '<w:bCs/>'], ["אבג", '<w:iCs/>']] as const)
it(`rejects unsupported active note semantics ${text} ${property} (${kind}, ${route})`, async () => {
  const input = note(kind, property, "", text), saved = Uint8Array.of(1, 2, 3), files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1, "active complex formatting must not be ignored");
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});

for (const route of ["command", "file"] as const) for (const failure of ["output limit", "cancel publication"] as const)
it(`preserves szCs source and atomic output on ${failure} (${route})`, async () => {
  const input = await fixture("note-ctl-gate-footnote-szCs"), original = input.slice(), previous = Uint8Array.of(1, 2, 3);
  const backing = createMemoryFuseFileSystem(), fs = createQuotaFuseFileSystem(backing, {maxBytes: 16 * 1024 * 1024, maxOpenFiles: 8});
  const controller = new AbortController(), cancelled = new Error("cancel note publication");
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const publish = fs.publish!; let intercepted = false;
    if (failure === "cancel publication") fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {intercepted = true; controller.abort(cancelled); yield bytes;}
    })(), options);
    const limits = failure === "output limit" ? {maxOutputBytes: 1} : {};
    const streams = {stdout: {async write() {}}, stderr: {async write() {}}};
    await assert.rejects(async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...streams})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, signal: controller.signal, ...createCommandArguments(args), stdin: toByteSource(""), ...streams}),
    failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === cancelled);
    assert.equal(intercepted, failure === "cancel publication");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy(); await backing.destroy();}
});

for (const route of ["async", "sync"] as const) for (const kind of ["footnote", "endnote"] as const)
it(`rejects inherited active complex size in ${kind} (${route})`, async () => {
  const input = note(kind, "", '<w:docDefaults><w:rPrDefault><w:rPr><w:szCs w:val="48"/></w:rPr></w:rPrDefault></w:docDefaults>', "אבג"), saved = Uint8Array.of(4, 5);
  const files = new Map([["/input.docx", input], ["/input.pdf", saved]]);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 1);
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.pdf", saved]]));
});

it("keeps the buffered source and destination intact when Latin note conversion is cancelled", async () => {
  const input = await fixture("note-ctl-gate-endnote-szCs"), original = input.slice(), saved = Uint8Array.of(4, 5);
  const files = new Map([["/input.docx", input], ["/input.pdf", saved]]), controller = new AbortController(), stopped = new Error("cancel note conversion");
  const conversion = runSofficeCli(args, files, "/", {signal: controller.signal});
  controller.abort(stopped);
  await assert.rejects(conversion, error => error === stopped);
  assert.deepEqual(files, new Map([["/input.docx", original], ["/input.pdf", saved]]));
});
