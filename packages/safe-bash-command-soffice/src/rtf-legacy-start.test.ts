import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-legacy-start.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
async function convert(rtf: string, target: string, route: "sync" | "async" | "file" | "command") {
  const input = encode(rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--convert-to", target, "--outdir", "/output", "/input.rtf"], fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return route === "sync" || route === "async" ? files.get(`/output/input.${target}`)! : await readFuseFile(fs, `/output/input.${target}`);
  } finally {await fs.destroy();}
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function attr(node: XmlElement, name: string) {return node.attributes.find(a => a.name === name)?.value;}
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(child => child.kind === "element" ? paragraphText(child) : child.kind === "text" || child.kind === "cdata" ? child.text : "").join("");
}

// Exact clean inputs and compact results from @matbee/libreoffice-converter 2.7.2
// WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Both PN records repeat
// the same start, but the second item continues; no modern list records exist.
for (const route of ["file", "sync"] as const) for (const sample of cases) if (sample.target !== "odt" || route === "file")
it(`retains legacy PNSTART: ${sample.target}/${sample.variant} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.sha256);
  const output = await convert(sample.rtf, sample.target, route);
  if (sample.target === "pdf") {
    const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    return;
  }
  const parts = readZipArchiveEntries(output);
  const root = parseXml(decode(parts.get(sample.target === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const paragraphs = [...elements(root)].filter(n => n.name === (sample.target === "docx" ? "w:p" : "text:p"));
  assert.deepEqual(paragraphs.map(paragraphText), sample.paragraphs, "labels stay in native metadata");
  if (sample.target === "docx") {
    const ids = paragraphs.map(p => [...elements(p)].find(n => n.name === "w:numId"));
    assert.ok(ids[0] && ids[1]);
    assert.equal(attr(ids[0], "w:val"), attr(ids[1], "w:val"), "consecutive items share numbering");
    assert.equal(ids[2], undefined, "pard resets the final paragraph");
    const numbering = [...elements(parseXml(decode(parts.get("word/numbering.xml"))))];
    const num = numbering.find(n => n.name === "w:num" && attr(n, "w:numId") === attr(ids[0]!, "w:val"))!;
    const abstractId = attr(num.children.find(n => n.name === "w:abstractNumId")!, "w:val");
    const definition = numbering.find(n => n.name === "w:abstractNum" && attr(n, "w:abstractNumId") === abstractId)!;
    const level = definition.children.find(n => n.name === "w:lvl" && attr(n, "w:ilvl") === "0")!;
    assert.equal(attr(level.children.find(n => n.name === "w:start")!, "w:val"), String(sample.start));
    assert.equal(attr(level.children.find(n => n.name === "w:numFmt")!, "w:val"), "decimal");
  } else {
    const flow = [...elements(root)].find(n => n.name === "office:text")!;
    assert.deepEqual(flow.children.map(n => n.name), ["text:list", "text:p"]);
    const list = flow.children[0]!;
    assert.equal(list.children.length, 2);
    const styles = [...elements(root), ...elements(parseXml(decode(parts.get("styles.xml"))))];
    const style = styles.find(n => n.name === "text:list-style" && attr(n, "style:name") === attr(list, "text:style-name"))!;
    const level = style.children.find(n => n.name === "text:list-level-style-number")!;
    assert.equal(Number(attr(level, "text:start-value") ?? 1), sample.start);
    assert.equal(attr(list.children[1]!, "text:start-value"), undefined, "the second item does not restart");
  }
});

for (const route of ["async", "command"] as const) it(`continues repeated PNSTART7 through ${route}`, async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "start7")!;
  // Recorded TXT bytes, with the independently owned BOM behavior excluded.
  assert.equal(decode(await convert(sample.rtf, "txt", route)), "    7. First item.\n    8. Second item.\nAFTER.\n");
});

for (const format of ["docx", "odt"] as const) it(`preserves the effective legacy sequence on ${format} reread`, async () => {
  const sample = cases.find(c => c.target === format && c.variant === "start7")!;
  const files = new Map([[`/input.${format}`, await convert(sample.rtf, format, "command")]]);
  const result = await runSofficeCli(["--convert-to", "txt", `/input.${format}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(decode(files.get("/input.txt")).split("\n").map(line => line.trimStart()), ["7. First item.", "8. Second item.", "AFTER.", ""]);
});

it("rejects overflowing legacy numbering without replacing output or leaving files", async () => {
  const sample = cases.find(c => c.target === "docx" && c.variant === "start7")!;
  const input = encode(sample.rtf.replaceAll("pnstart7", "pnstart2147483647")), previous = encode("previous DOCX");
  const files = new Map([["/input.rtf", input], ["/input.docx", previous]]);
  const sync = runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files);
  assert.equal(sync.exitCode, 1);
  assert.ok(sync.stderr.includes("RTF list counter exceeds numbering range"), sync.stderr);
  assert.deepEqual(files.get("/input.docx"), previous);
  const fs = createMemoryFuseFileSystem(), handles = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); handles.add(entry.fh); return entry;},
    async open(...args: Parameters<typeof fs.open>) {const handle = await fs.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof fs.release>) {handles.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    let diagnostic = "";
    const result = await runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem, stdout: sinks.stdout, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}
    });
    assert.equal(result.exitCode, 1);
    assert.ok(diagnostic.includes("RTF list counter exceeds numbering range"), diagnostic);
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
