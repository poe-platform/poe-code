import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-odt-text-alignment/recorded.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function elements(node: XmlElement): XmlElement[] {return [node, ...node.children.flatMap(elements)];}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(value => value.kind === "element" ? text(value) : value.kind === "text" ? value.text : "").join("");
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  for (const [name, value] of parts) if (name.endsWith(".xml")) parseXml(decode(value));
  const nodes = elements(parseXml(decode(parts.get("content.xml"))));
  const style = (node: XmlElement) => nodes.find(s => s.name === "style:style" && attr(s, "style:name") === attr(node, "text:style-name"));
  for (const node of nodes) if (attr(node, "style:vertical-align") !== undefined)
    assert.equal(node.name, "style:paragraph-properties");
  return nodes.filter(node => node.name === "text:p" || node.name === "text:h").map(node => ({
    text: text(node),
    verticalAlign: attr(style(node)?.children.find(p => p.name === "style:paragraph-properties"), "style:vertical-align") ?? null,
    runs: elements(node).filter(n => n.name === "text:span").map(span => ({text: text(span),
      size: attr(style(span)?.children.find(p => p.name === "style:text-properties"), "fo:font-size")}))
  }));
}
async function convert(input: Uint8Array, route: "async" | "file" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "odt:writer8", "--outdir", "/", "/input.docx"];
  if (route === "async") {
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get("/input.odt")!;
  }
  const fs = createMemoryFuseFileSystem();
  const scratch = new Set<Parameters<typeof fs.release>[1]>();
  let chunks = 0;
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) {
      return fs.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    }
  };
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.odt", encode("previous"));
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...io})
      : await createSofficeCommand().execute({fs: filesystem, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.ok(chunks);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.odt"]);
    return await readFuseFile(fs, "/input.odt");
  } finally {await fs.destroy();}
}
function fixture(variant: string) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-text-alignment/${variant}.docx`, import.meta.url)));
}
it("matches recorded WASM DOCX-to-ODT paragraph alignment, including uniform-size text", async () => {
  for (const entry of recorded.cases) {
    const input = fixture(entry.variant);
    assert.equal(createHash("sha256").update(input).digest("hex"), entry.inputSHA256);
    const paragraphs = inspect(await convert(input, "async"));
    assert.deepEqual(paragraphs.map(({text, verticalAlign}) => ({text, verticalAlign})), entry.paragraphs, entry.variant);
    assert.deepEqual(paragraphs[0]!.runs, entry.variant === "uniform-top" ? [{text: "Small LARGE tail.", size: "11pt"}] : [
      {text: "Small ", size: "11pt"}, {text: "LARGE", size: "30pt"}, {text: " tail.", size: "11pt"}
    ]);
  }
});
for (const route of ["file", "command"] as const) it(`retains body alignment through ${route} with bounded publication and cleanup`, async () => {
  assert.deepEqual(inspect(await convert(fixture("top"), route)).map(({text, verticalAlign}) => ({text, verticalAlign})), recorded.cases.find(c => c.variant === "top")!.paragraphs);
});

it("resolves document defaults, paragraph style inheritance, direct overrides and explicit resets", async () => {
  const alignment = (value: string) => `<w:textAlignment w:val="${value}"/>`;
  const paragraph = (label: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${label}</w:t></w:r></w:p>`;
  const style = (name: string, properties: string, parent = "") => `<w:style w:type="paragraph" w:styleId="${name}"${name === "Normal" ? ' w:default="1"' : ""}>${parent ? `<w:basedOn w:val="${parent}"/>` : ""}<w:pPr>${properties}</w:pPr></w:style>`;
  const use = (name: string) => `<w:pStyle w:val="${name}"/>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:pPrDefault><w:pPr>${alignment("bottom")}</w:pPr></w:pPrDefault></w:docDefaults>${style("Normal", alignment("top"))}${style("Child", "", "Normal")}${style("Auto", alignment("auto"), "Child")}${style("Base", alignment("baseline"), "Child")}${style("Document", "")}</w:styles>`),
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraph("Default style")}${paragraph("Inherited", use("Child"))}${paragraph("Center", use("Child") + alignment("center"))}${paragraph("Auto", use("Child") + alignment("auto"))}${paragraph("Baseline", use("Child") + alignment("baseline"))}${paragraph("Style auto", use("Auto"))}${paragraph("Style baseline", use("Base"))}${paragraph("Document defaults", use("Document"))}${paragraph("Heading", use("Child") + '<w:outlineLvl w:val="0"/>')}${paragraph("Next default")}</w:body></w:document>`)
  });
  const output = inspect(await convert(input, "async"));
  assert.deepEqual(output.map(p => p.verticalAlign), ["top", "top", "middle", "auto", "baseline", "auto", "baseline", "bottom", "top", "top"]);
  assert.deepEqual(output.map(p => p.text), ["Default style", "Inherited", "Center", "Auto", "Baseline", "Style auto", "Style baseline", "Document defaults", "Heading", "Next default"]);
});
it("keeps synchronous ODT conversion explicitly unsupported without altering files", () => {
  const input = fixture("top"), sentinel = encode("previous"), files = new Map([["/input.docx", input], ["/input.odt", sentinel]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("requires the asynchronous runSofficeCli API"));
  assert.deepEqual(files, new Map([["/input.docx", input], ["/input.odt", sentinel]]));
});
for (const failure of ["input limit", "output limit", "cancel publication"] as const)
it(`preserves aligned input and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  const input = fixture("top"), sentinel = encode("previous"), scratch = new Set<Parameters<typeof fs.release>[1]>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", sentinel);
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/input.docx"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
