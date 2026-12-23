import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-section-columns.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const compact = (text: string) => text.split(/\s+/u).join("");
async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string, extension = "rtf", success = true) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), previous = encode("previous output");
  const source = `/input.${extension}`, destination = `/input.${format}`, files = new Map([[source, input], [destination, previous]]);
  const args = ["--headless", "--convert-to", format, "--outdir", "/", source];
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, source, input); await writeFuseFile(fs, `/input.${format}`, previous);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, success ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(buffered ? files.get(source) : await readFuseFile(fs, source), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [source.slice(1), `input.${format}`].sort());
    const output = buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
    if (!success) assert.deepEqual(output, previous);
    return output;
  } finally {await fs.destroy();}
}
function columns(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes), name = format === "docx" ? "word/document.xml" : "content.xml";
  const nodes = [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))];
  if (format === "docx") {
    const sections = nodes.filter(n => n.name === "w:sectPr");
    return (sections.length ? sections : [undefined]).map(section => {
      const cols = section?.children.find(n => n.name === "w:cols");
      return cols ? Number(attr(cols, "w:num") ?? 1) : 1;
    });
  }
  return nodes.filter(n => n.name === "text:section").map(section => {
    const style = nodes.find(n => n.name === "style:style" && attr(n, "style:name") === attr(section, "text:style-name"))!;
    const props = style.children.find(n => n.name === "style:section-properties")!, cols = props.children.find(n => n.name === "style:columns")!;
    assert.equal(attr(props, "text:dont-balance-text-columns"), "true");
    assert.equal(attr(cols, "fo:column-gap"), "36pt");
    return Number(attr(cols, "fo:column-count"));
  });
}

// Recorded WASM pages exercise both implementations without running an oracle in CI.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
it(`flows recorded RTF section columns: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const pdf = PdfDocument.load(await convert(input, route, "pdf"));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index), glyphs = page.evaluateDisplayList().glyphs;
    const text = glyphs.map(g => g.unicode).join("");
    assert.equal(compact(text), compact(expected.text));
    for (const start of expected.starts) {
      const offset = text.indexOf(start.text), glyph = glyphs[offset];
      assert.ok(offset >= 0 && glyph, start.text);
      // The separately tracked RTF body origin differs by 0.1pt.
      assert.ok(Math.abs(glyph.matrix[4] - start.origin[0]!) < 0.12, `${start.text}: x=${glyph.matrix[4]}, expected ${start.origin[0]}`);
      assert.ok(Math.abs(page.height - glyph.baselineY - start.origin[1]!) < 0.12);
    }
  }
});
for (const route of ["command", "async"] as const) for (const sample of recorded.cases)
it(`exports editable section columns: ${sample.name} (${route})`, async () => {
  const format = sample.name.startsWith("odt") ? "odt" : "docx";
  const output = await convert(encode(sample.rtf), route, format);
  assert.deepEqual(columns(output, format), format === "odt" && sample.count === 1 ? [] : [sample.count]);
});
for (const route of ["command", "async"] as const) for (const format of ["docx", "odt"])
it(`retains columns across text resets and restores defaults at sectd (${route}, ${format})`, async () => {
  const input = encode(String.raw`{\rtf1\sectd\cols3\plain\pard First\par\sect Second\par\sect\sectd Third\par}`);
  assert.deepEqual(columns(await convert(input, route, format), format), format === "docx" ? [3, 3, 1] : [3, 3]);
  const ignored = encode(String.raw`{\rtf1{\*\unknown\cols3} First\par}`);
  assert.deepEqual(columns(await convert(ignored, route, format), format), format === "docx" ? [1] : []);
});
for (const route of ["file", "async"] as const)
it(`exposes column flow through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-long-three")!;
  assert.equal(PdfDocument.load(await convert(encode(sample.rtf), route, "pdf")).pageCount, 1);
});
for (const format of ["docx", "odt"])
it(`keeps unbalanced columns when reopening exported ${format}`, async () => {
  // Explicit margins isolate column flow from the ODT reader's default-page fallback.
  const sample = recorded.cases.find(c => c.name === "docx-two")!;
  const editable = await convert(encode(sample.rtf), "command", format);
  const pdf = PdfDocument.load(await convert(editable, "command", "pdf", format));
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs, text = glyphs.map(g => g.unicode).join("");
  assert.equal(compact(text), compact(sample.pages[0]!.text));
  for (const start of sample.pages[0]!.starts) {
    const glyph = glyphs[text.indexOf(start.text)];
    assert.ok(glyph, start.text);
    assert.ok(Math.abs(glyph.matrix[4] - start.origin[0]!) < 0.12, `${start.text}: x=${glyph.matrix[4]}, expected ${start.origin[0]}`);
    assert.ok(Math.abs(792 - glyph.baselineY - start.origin[1]!) < 0.12, `${start.text}: y=${792 - glyph.baselineY}, expected ${start.origin[1]}`);
  }
});
for (const route of ["command", "sync"] as const)
it(`rejects unusable column counts before allocating frames (${route})`, async () => {
  await convert(encode(String.raw`{\rtf1\cols2147483647 Body\par}`), route, "pdf", "rtf", false);
});
for (const format of ["docx", "odt", "pdf"]) for (const mode of ["output limit", "cancel", "publish"] as const)
it(`cleans up column conversion and preserves the destination on ${mode} (${format})`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  const input = encode(recorded.cases.find(c => c.name === "docx-two")!.rtf), saved = encode("previous output");
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write" && mode === "publish") throw failure;
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); if (mode === "cancel") controller.abort(failure); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output limit" ? {maxOutputBytes: 8} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.rtf", `input.${format}`].sort());
  } finally {await backing.destroy();}
});
it("keeps section columns independent across files in one conversion", async () => {
  const fs = createMemoryFuseFileSystem(), names = ["docx-two", "docx-plain", "docx-three"];
  try {
    for (const name of names) await writeFuseFile(fs, `/${name}.rtf`, encode(recorded.cases.find(c => c.name === name)!.rtf));
    assert.equal((await runSofficeFileCli(["--convert-to", "pdf", ...names.map(name => `/${name}.rtf`)], {
      filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}
    })).exitCode, 0);
    for (const name of names) assert.equal(PdfDocument.load(await readFuseFile(fs, `/${name}.pdf`)).pageCount, name === "docx-plain" ? 2 : 1);
  } finally {await fs.destroy();}
});
