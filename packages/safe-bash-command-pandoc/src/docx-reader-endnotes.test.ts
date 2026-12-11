import "safe-bash-docx-engine";
import {readFileSync} from "node:fs";
import {expect, it, vi} from "vitest";
import {createCompressionCodec} from "@poe-code/compression";
import {createZipCodec, type ZipLimits} from "@poe-code/office-package/zip";
import {parseFragment, type DefaultTreeAdapterMap} from "parse5";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";
import type {Block} from "./ast-types.js";

const encode = (text: string) => new TextEncoder().encode(text);
const controls = Object.fromEntries(["footnote", "endnote"].map(kind =>
  [kind, readFileSync(new URL(`./fixtures/note-control-${kind}.docx`, import.meta.url))]));
const evidence: Block[] = [
  {t: "Para", c: [{t: "Strong", c: [{t: "Str", c: "Evidence"}]}, {t: "Space"}, {t: "Emph", c: [{t: "Str", c: "verified"}]}]},
  {t: "Para", c: [{t: "Link", c: [["", [], []], [{t: "Str", c: "Ada"}], ["https://example.com/evidence", ""]]}]}
];
const expected: Block[] = [{t: "Para", c: [
  {t: "Str", c: "Before"}, {t: "Note", c: evidence}, {t: "Str", c: "between"},
  {t: "Note", c: [{t: "Para", c: [{t: "Str", c: "Footnote"}]}]},
  {t: "Note", c: [{t: "Para", c: [{t: "Str", c: "Second"}]}]},
  {t: "Note", c: evidence}, {t: "Str", c: "after"}
]}];

function parts(strict = false): Record<string, string> {
  const w = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const r = strict ? "http://purl.oclc.org/ooxml/officeDocument/relationships" : "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
  return {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      [["document", "document.main"], ["notes/end", "endnotes"], ["notes/foot", "footnotes"]].map(([name, type]) =>
        `<Override PartName="/word/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${type}+xml"/>`).join("") + '</Types>',
    "_rels/.rels": `<Relationships xmlns="${rels}"><Relationship Id="doc" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `<w:document xmlns:w="${w}"><w:body><w:p><w:r><w:t>Before</w:t><w:endnoteReference w:id="1"/><w:t>between</w:t><w:footnoteReference w:id="1"/><w:endnoteReference w:id="2"/><w:endnoteReference w:id="1"/><w:t>after</w:t></w:r></w:p></w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${rels}"><Relationship Id="end" Type="${r}/endnotes" Target="notes/end.xml"/><Relationship Id="foot" Type="${r}/footnotes" Target="notes/foot.xml"/></Relationships>`,
    "word/notes/end.xml": `<w:endnotes xmlns:w="${w}" xmlns:r="${r}"><w:endnote w:id="-1" w:type="separator"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>` +
      '<w:endnote w:id="0" w:type="continuationSeparator"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>' +
      '<w:endnote w:id="1"><w:p><w:r><w:endnoteRef/><w:t xml:space="preserve"> </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>Evidence</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>verified</w:t></w:r></w:p>' +
      '<w:p><w:hyperlink r:id="link"><w:r><w:t>Ada</w:t></w:r></w:hyperlink></w:p></w:endnote>' +
      '<w:endnote w:id="2" w:type="normal"><w:p><w:r><w:t>Second</w:t></w:r></w:p></w:endnote></w:endnotes>',
    "word/notes/foot.xml": `<w:footnotes xmlns:w="${w}"><w:footnote w:id="1"><w:p><w:r><w:t>Footnote</w:t></w:r></w:p></w:footnote></w:footnotes>`,
    "word/notes/_rels/end.xml.rels": `<Relationships xmlns="${rels}"><Relationship Id="link" Type="${r}/hyperlink" Target="https://example.com/evidence" TargetMode="External"/></Relationships>`
  };
}

async function archive(source = parts()) {
  const limits: ZipLimits = {maxArchiveBytes: 1e6, maxEntryBytes: 1e6, maxTotalBytes: 1e6, maxMembers: 100,
    maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 65535, maxTextBytes: 65535, chunkSize: 4096};
  const signal = new AbortController().signal;
  const codec = createZipCodec({compression: createCompressionCodec(), yieldTurn: async () => {}, fail(message) {throw new Error(message);}});
  const entries = await Promise.all(Object.entries(source).map(([name, text]) => codec.makeZipEntry(name, encode(text),
    {modified: new Date("2000-01-01T00:00:00Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, signal)));
  return codec.writeZipArchive({entries, comment: new Uint8Array()}, limits, signal);
}

it.each(["footnote", "endnote"])("reads the native docx-command %s control as a positioned typed Note", async kind => {
  const bytes = controls[kind]!, original = Uint8Array.from(bytes);
  const result = await convert([{bytes}], {from: "docx", to: "json", failIfWarnings: true}, {});
  if (result.kind !== "text") throw new Error("Expected JSON");
  expect(JSON.parse(result.text).blocks).toEqual([{t: "Para", c: [
    {t: "Str", c: "Result"}, {t: "Space"}, {t: "Str", c: "confirmed."},
    {t: "Note", c: [{t: "Para", c: [
      {t: "Str", c: "Evidence"}, {t: "Space"}, {t: "Str", c: "verified"}, {t: "Space"},
      {t: "Str", c: "by"}, {t: "Space"}, {t: "Str", c: "Ada."}
    ]}]}
  ]}]);
  expect(result.diagnostics).toEqual([]);
  expect(Uint8Array.from(bytes)).toEqual(original);
});

it.each([false, true])("preserves mixed IDs, repeated endnotes, rich bodies and placement (strict=%s)", async strict => {
  const bytes = await archive(parts(strict)), original = bytes.slice();
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual(expected);
  expect(bytes).toEqual(original);
});

it("exports independently associated HTML references, definitions and backlinks", async () => {
  const result = await convert([{bytes: await archive()}], {from: "docx", to: "html"}, {});
  if (result.kind !== "text") throw new Error("Expected HTML");
  const elements: DefaultTreeAdapterMap["element"][] = [];
  const visit = (node: DefaultTreeAdapterMap["node"]) => {
    if ("tagName" in node) elements.push(node);
    if ("childNodes" in node) node.childNodes.forEach(visit);
  };
  visit(parseFragment(result.text));
  const attr = (node: DefaultTreeAdapterMap["element"], name: string) => node.attrs.find(a => a.name === name)?.value;
  const text = (node: DefaultTreeAdapterMap["node"]): string => "value" in node ? node.value : "childNodes" in node ? node.childNodes.map(text).join("") : "";
  const references = elements.filter(node => attr(node, "role") === "doc-noteref");
  expect(references).toHaveLength(4);
  expect(new Set(references.map(node => attr(node, "href"))).size).toBe(4);
  for (const [index, reference] of references.entries()) {
    const definition = elements.find(node => `#${attr(node, "id")}` === attr(reference, "href"))!;
    expect(definition.tagName).toBe("li");
    expect(text(definition)).toBe(["Evidence verified\nAda↩", "Footnote↩", "Second↩", "Evidence verified\nAda↩"][index]);
    const paragraph = definition.childNodes.at(-1)!;
    if (!("childNodes" in paragraph)) throw new Error("Expected note paragraph");
    const backlink = paragraph.childNodes.at(-1) as DefaultTreeAdapterMap["element"];
    expect(attr(backlink, "role")).toBe("doc-backlink");
    expect(attr(backlink, "href")).toBe(`#${attr(reference, "id")}`);
  }
});

it("exports Markdown note definitions with matching bodies and reference positions", async () => {
  const result = await convert([{bytes: await archive()}], {from: "docx", to: "markdown"}, {});
  if (result.kind !== "text") throw new Error("Expected Markdown");
  expect(result.text).toContain("Before[^1]between[^2][^3][^4]after");
  expect(result.text).toContain("[^1]: **Evidence** *verified*");
  expect(result.text).toContain("[^2]: Footnote");
  expect(result.text).toContain("[^3]: Second");
  expect(result.text).toContain("[^4]: **Evidence** *verified*");
  expect((await readDocument({bytes: encode(result.text)}, {from: "markdown"}, {})).blocks).toEqual(expected);
});

it.each(["missing", "separator", "continuationSeparator", "cycle", "cross-kind cycle"])("rejects %s endnote references", async mode => {
  const source = parts();
  if (mode === "cycle" || mode === "cross-kind cycle") {
    source["word/notes/end.xml"] = source["word/notes/end.xml"]!.replace("<w:t>Second</w:t>", `<w:${mode === "cycle" ? "endnote" : "footnote"}Reference w:id="${mode === "cycle" ? "2" : "1"}"/>`);
    if (mode === "cross-kind cycle") source["word/notes/foot.xml"] = source["word/notes/foot.xml"]!.replace("<w:t>Footnote</w:t>", '<w:endnoteReference w:id="2"/>');
  } else source["word/document.xml"] = source["word/document.xml"]!.replace('<w:endnoteReference w:id="1"/>', `<w:endnoteReference w:id="${mode === "missing" ? "99" : mode === "separator" ? "-1" : "0"}"/>`);
  await expect(readDocument({bytes: await archive(source)}, {from: "docx"}, {})).rejects.toMatchObject({code: "E_PARSE"});
});

it.each(["foot", "end"])("rejects unknown %s note types even when unreferenced", async kind => {
  const source = parts(), path = `word/notes/${kind}.xml`;
  source[path] = source[path]!.replace('w:id="1"', 'w:id="99" w:type="unknown"');
  await expect(readDocument({bytes: await archive(source)}, {from: "docx"}, {})).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
});

it("reads tables in endnotes and permits noncyclic cross-kind references with the same ID", async () => {
  const source = parts();
  source["word/notes/foot.xml"] = source["word/notes/foot.xml"]!.replace('<w:t>Footnote</w:t>', '<w:endnoteReference w:id="1"/>');
  source["word/notes/end.xml"] = source["word/notes/end.xml"]!.replace('<w:p><w:r><w:t>Second</w:t></w:r></w:p>',
    '<w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>');
  const document = await readDocument({bytes: await archive(source)}, {from: "docx"}, {});
  const paragraph = document.blocks[0];
  if (paragraph?.t !== "Para") throw new Error("Expected paragraph");
  expect(paragraph.c[3]).toEqual({t: "Note", c: [{t: "Para", c: [{t: "Note", c: evidence}]}]});
  const note = paragraph.c[4];
  if (note?.t !== "Note" || note.c[0]?.t !== "Table") throw new Error("Expected table in endnote");
  expect(note.c[0].c[4][0]?.[3][0]?.[1][0]?.[4]).toEqual([{t: "Plain", c: [{t: "Str", c: "Cell"}]}]);
});

it.each(["output", "work", "retained", "cancel"])("preserves bytes and publishes no output on %s failure", async mode => {
  const bytes = await archive(), original = bytes.slice(), controller = new AbortController();
  const write = vi.fn(async () => {});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "html"}, {
    limits: mode === "output" ? {outputBytes: 32} : mode === "work" ? {work: 1} : mode === "retained" ? {retainedBytes: 1} : {},
    signal: controller.signal, yield: async () => {if (mode === "cancel") controller.abort();},
    output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});

it("preserves endnotes through the command and keeps parse failures atomic", async () => {
  const fs = createMemoryFuseFileSystem();
  for (const valid of [true, false]) {
    const source = parts();
    if (!valid) source["word/notes/end.xml"] = source["word/notes/end.xml"]!.replace('w:id="1"', 'w:id="99"');
    const bytes = await archive(source);
    await writeFuseFile(fs, "/input.docx", bytes);
    await writeFuseFile(fs, "/result.json", encode("KEEP"));
    let stderr = "";
    const result = await createPandocCommand().execute({command: "pandoc", args: ["-f", "docx", "-t", "json", "/input.docx", "-o", "/result.json"],
      cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    const output = new TextDecoder().decode(await readFuseFile(fs, "/result.json"));
    if (valid) {
      expect(result.exitCode, stderr).toBe(0);
      expect(JSON.parse(output).blocks).toEqual(expected);
    } else {
      expect(result.exitCode).not.toBe(0);
      expect(stderr).toContain("E_PARSE");
      expect(output).toBe("KEEP");
    }
    expect(await readFuseFile(fs, "/input.docx")).toEqual(bytes);
    expect((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort()).toEqual(["input.docx", "result.json"]);
  }
});
