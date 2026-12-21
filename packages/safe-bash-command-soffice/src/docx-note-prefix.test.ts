import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-note-prefix/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}

async function convert(input: Uint8Array, format: "pdf" | "odt", route: "command" | "sync" | "file") {
  const original = input.slice(), backing = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  const handles = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    const args = ["--headless", "--convert-to", format, "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), original);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), route === "sync" ? ["source.docx"] : ["source.docx", `source.${format}`]);
    return route === "sync" ? files.get(`/source.${format}`)! : await readFuseFile(backing, `/source.${format}`);
  } finally {await backing.destroy();}
}

// Character styles recorded from Matbee LibreOffice WASM 2.7.2. Marker placement
// is independent: compare authored words, including split runs and UTF-8 offsets.
// LibreOffice d1c9e0e4, DomainMapper.cxx:4619-4625 retains text sharing a note run.
for (const sample of reference)
for (const format of ["pdf", "odt"] as const)
for (const route of (format === "pdf" ? ["command", "sync"] : ["command"]) as ("command" | "sync")[])
it(`preserves authored note prefix styles: ${sample.file} (${route} ${format})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-note-prefix/${sample.file}`, import.meta.url)));
  const output = await convert(input, format, route);
  const characters: {text: string; font: string | undefined; size: number; color: string | undefined}[] = [];
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    for (let page = 0; page < pdf.pageCount; page++) for (const glyph of pdf.getPage(page).evaluateDisplayList().glyphs) {
      characters.push({text: glyph.unicode, font: glyph.fontName, size: glyph.fontSize,
        color: [glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255).toString(16).padStart(2, "0")).join("")});
    }
  } else {
    const parts = readZipArchiveEntries(output);
    const nodes = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
    const note = nodes.find(node => node.localName === "note-body")!;
    assert.ok(note);
    function visit(node: XmlElement, inherited: Record<string, string> = {}) {
      const properties = {...inherited};
      const style = nodes.find(candidate => candidate.localName === "style" && attr(candidate, "name") === attr(node, "style-name"));
      for (const property of style?.children.find(child => child.localName === "text-properties")?.attributes ?? []) properties[property.localName] = property.value;
      for (const part of node.content) {
        if (part.kind === "element") visit(part, properties);
        else if (part.kind === "text") for (const text of part.text) characters.push({text,
          font: properties["font-family"]?.split(" ").join(""), size: parseFloat(properties["font-size"] ?? ""), color: properties.color?.slice(1)});
      }
    }
    visit(note);
  }
  const text = characters.map(character => character.text).join("");
  for (const word of sample.words) {
    const start = text.indexOf(word.text);
    assert.ok(start >= 0, `${word.text} present in ${text}`);
    assert.equal(text.indexOf(word.text, start + 1), -1, `${word.text} occurs once`);
    assert.deepEqual(characters.slice(start, start + word.text.length), [...word.text].map(text => ({text, font: format === "odt" && word.font === "LiberationSans" ? "Arial" : word.font, size: word.size, color: word.color})), word.text);
  }
  if (format === "pdf") {
    assert.ok(text.split(" ").join("").includes("Bodybefore"));
    assert.ok(text.split(" ").join("").includes("Bodyafter"));
  }
});

for (const format of ["pdf", "odt"] as const)
it(`preserves a split Unicode note prefix through the file API (${format})`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-note-prefix/endnote-middle-same-run-unicode.docx", import.meta.url)));
  assert.deepEqual(await convert(input, format, "file"), await convert(input, format, "command"));
});

for (const format of ["pdf", "odt"] as const)
for (const failure of ["output limit", "storage", "cancellation"] as const)
it(`keeps noninitial endnote output atomic on ${failure} (${format})`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-note-prefix/endnote-second-paragraph-unicode.docx", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = Uint8Array.of(1, 2, 3), error = new Error(failure);
  const handles = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "cancellation") controller.abort(error); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, `/source.${format}`, previous);
    if (failure === "storage") t.mock.method(PagedStorage.prototype, "write", async () => {throw error;});
    const pending = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", format, "/source.docx"]),
      stdin: toByteSource(""), signal: controller.signal, stdout: {async write() {}}, stderr: {async write() {}}
    });
    await assert.rejects(async () => await pending, failure === "output limit" ? {message: "Output byte limit exceeded"} : error);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, `/source.${format}`), previous);
    assert.equal(handles.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", `source.${format}`]);
  } finally {await backing.destroy();}
});
