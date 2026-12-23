import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-legacy-affixes.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", target, "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    const retained = route === "file" || route === "command";
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), retained ? [`input.${target}`, "input.rtf"].sort() : ["input.rtf"]);
    return retained ? await readFuseFile(fs, `/input.${target}`) : files.get(`/input.${target}`)!;
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" || c.kind === "cdata" ? c.text : "").join("");
}
function checkEditable(output: Uint8Array, target: string, prefix: string, suffix: string) {
  const parts = readZipArchiveEntries(output), docx = target === "docx";
  const nodes = [...elements(parseXml(decode(parts.get(docx ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const paragraphs = nodes.filter(n => n.name === (docx ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(text), ["First item.", "Second item.", "AFTER."]);
  if (docx) {
    assert.ok(parts.has("word/numbering.xml"), "native numbering part is retained");
    const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    assert.deepEqual(numbering.filter(n => n.name === "w:lvlText").map(n => attr(n, "w:val")), [`${prefix}%1${suffix}`]);
    const ids = nodes.filter(n => n.name === "w:numId").map(n => attr(n, "w:val"));
    assert.equal(ids.length, 2); assert.equal(ids[0], ids[1]);
    assert.ok(![...elements(paragraphs.at(-1)!)].some(n => n.name === "w:numPr"));
  } else {
    const styles = [...nodes, ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const list = nodes.find(n => n.name === "text:list")!;
    const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
    const level = style.children.find(n => n.name === "text:list-level-style-number")!;
    assert.equal(attr(level, "style:num-prefix") ?? "", prefix);
    assert.equal(attr(level, "style:num-suffix") ?? "", suffix);
    assert.equal(nodes.filter(n => n.name === "text:list-item").length, 2);
    assert.equal(nodes.find(n => n.name === "office:text")!.children.at(-1)!.name, "text:p");
  }
}

// Exact clean inputs and metadata/text recorded with LibreOffice WASM 2.7.2,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`retains legacy numbering affixes: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") {
    const pdf = PdfDocument.load(output), glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), [...sample.text!].filter(c => c.trim()).join(""));
  } else {
    const prefix = sample.target === "docx" ? sample.label!.split("%1")[0]! : sample.prefix!;
    const suffix = sample.target === "docx" ? sample.label!.split("%1")[1]! : sample.suffix!;
    checkEditable(output, sample.target, prefix, suffix);
  }
});

for (const route of ["async", "command"] as const) it(`retains parenthesized labels through ${route}`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "prefix")!;
  // Recorded TXT labels; generic BOM/newline differences remain separate.
  assert.equal(decode(await convert(sample.rtf, "txt", route)), "    (1) First item.\n    (2) Second item.\nAFTER.\n");
});

for (const target of ["docx", "odt"]) it(`retains affixes when reopening ${target}`, async () => {
  const sample = cases.find(c => c.target === target && c.variant === "prefix")!;
  const output = await convert(sample.rtf, target, "file"), files = new Map([[`/input.${target}`, output]]);
  const other = target === "docx" ? "odt" : "docx";
  const result = await runSofficeCli(["--convert-to", other, `/input.${target}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  checkEditable(files.get(`/input.${other}`)!, other, "(", ")");
});

for (const [before, after, prefix, suffix] of [
  [String.raw`\'ab`, String.raw`\'bb`, "«", "»"],
  [String.raw`\u-10179?\u-8704?`, String.raw`\u9733?`, "😀", "★"],
  [String.raw`\{&`, String.raw`\}"`, "{&", '}"'],
  ["", "", "", ""],
  ["x".repeat(254), "", "x".repeat(254), ""],
  [String.raw`{\b (}`, String.raw`{\i )}`, "(", ")"],
  ["section ", ") end", "section ", ") end"]
] as const) it(`decodes literal affixes without leaking them into body text: ${prefix}/${suffix}`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "prefix")!;
  const rtf = sample.rtf.replaceAll(String.raw`{\pntxtb(}{\pntxta)}`, `{\\pntxtb ${before}}{\\pntxta ${after}}`);
  checkEditable(await convert(rtf, "docx", "file"), "docx", prefix, suffix);
});

it("keeps the default suffix when PNTXTA is absent", async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "prefix")!;
  checkEditable(await convert(sample.rtf.replaceAll(String.raw`{\pntxta)}`, ""), "docx", "sync"), "docx", "(", ".");
});

for (const suffix of ["explicit", "default"]) it(`rejects oversized legacy affixes with ${suffix} suffix atomically and releases retained storage`, async () => {
  const fs = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const sample = cases.find(c => c.target === "docx" && c.variant === "prefix")!;
  const source = suffix === "default" ? sample.rtf.replaceAll(String.raw`{\pntxta)}`, "") : sample.rtf;
  const input = encode(source.replaceAll(String.raw`\pntxtb(`, `\\pntxtb ${"x".repeat(254)}`)), previous = encode("saved DOCX");
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, stdout: sinks.stdout, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("RTF list label exceeds 255 characters"), diagnostic);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
    const files = new Map([["/input.rtf", input], ["/input.docx", previous]]);
    assert.equal(runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files).exitCode, 1);
    assert.deepEqual(files.get("/input.docx"), previous);
  } finally {await fs.destroy();}
});
