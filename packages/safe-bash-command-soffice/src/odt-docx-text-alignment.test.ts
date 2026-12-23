import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/odt-docx-text-alignment.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function elements(node: XmlElement): XmlElement[] {return [node, ...node.children.flatMap(elements)];}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  for (const [name, value] of parts) if (name.endsWith(".xml")) parseXml(decode(value));
  const nodes = elements(parseXml(decode(parts.get("word/document.xml"))));
  const text = (node: XmlElement) => elements(node).filter(n => n.name === "w:t").map(n => n.text).join("");
  for (const node of nodes) if (node.children.some(n => n.name === "w:textAlignment")) assert.equal(node.name, "w:pPr");
  return nodes.filter(node => node.name === "w:p" && node.children.some(n => n.name === "w:r")).map(node => ({
    text: text(node),
    textAlignment: attr(node.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:textAlignment"), "w:val") ?? "auto",
    runs: node.children.filter(n => n.name === "w:r").map(run => ({text: text(run),
      size: attr(run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:sz"), "w:val")}))
  }));
}
async function convert(input: Uint8Array, route: "async" | "sync" | "file" | "command") {
  const original = input.slice(), args = ["--headless", "--convert-to", "docx:Office Open XML Text", "--outdir", "/", "/input.odt"];
  if (route === "async" || route === "sync") {
    const files = new Map([["/input.odt", input]]);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get("/input.docx")!;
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
    await writeFuseFile(fs, "/input.odt", input);
    await writeFuseFile(fs, "/input.docx", encode("previous"));
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...io})
      : await createSofficeCommand().execute({fs: filesystem, cwd: "/", env: {}, command: "soffice", ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.ok(chunks);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.odt"]);
    return await readFuseFile(fs, "/input.docx");
  } finally {await fs.destroy();}
}
function fixture(variant: string) {
  return new Uint8Array(readFileSync(new URL(`./fixtures/odt-vertical-alignment/${variant}.odt`, import.meta.url)));
}
for (const route of ["async", "sync"] as const) it(`matches recorded WASM ODT-to-DOCX paragraph alignment (${route})`, async () => {
  let plain: Map<string, Uint8Array> | undefined;
  for (const entry of recorded.cases) {
    const input = fixture(entry.variant);
    assert.equal(createHash("sha256").update(input).digest("hex"), entry.inputSHA256);
    const output = await convert(input, route), paragraphs = inspect(output);
    assert.deepEqual(paragraphs.map(({text, textAlignment}) => ({text, textAlignment})),
      entry.paragraphs.map(p => ({...p, textAlignment: p.textAlignment ?? "auto"})), entry.variant);
    if (route === "async") {
      assert.deepEqual(paragraphs[0]!.runs, entry.variant === "uniform-top" ? [{text: "Small LARGE tail.", size: "24"}] : [
        {text: "Small ", size: "24"}, {text: "LARGE", size: "60"}, {text: " tail.", size: "24"}
      ]);
      assert.deepEqual(paragraphs[1]!.runs, [{text: "Second paragraph.", size: "24"}]);
      const parts = readZipArchiveEntries(output);
      if (entry.variant === "plain") plain = parts;
      else if (entry.variant !== "uniform-top") {
        // Removing the one changed property restores every output member,
        // including run styles, paragraph scope and page geometry.
        const xml = decode(parts.get("word/document.xml"));
        parts.set("word/document.xml", encode(xml.replace(`<w:textAlignment w:val="${entry.paragraphs[0]!.textAlignment}"/>`, '<w:textAlignment w:val="auto"/>')));
        assert.deepEqual(parts, plain, entry.variant);
      }
    }
  }
});
for (const route of ["file", "command"] as const) it(`retains paragraph alignment through ${route} with bounded publication and cleanup`, async () => {
  assert.deepEqual(inspect(await convert(fixture("top"), route)).map(p => p.textAlignment), ["top", "auto"]);
});

for (const route of ["async", "sync"] as const) it(`resolves defaults, inheritance, overrides, resets and headings (${route})`, async () => {
  const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
  const style = (name: string, value = "", parent = "") => `<style:style style:name="${name}" style:family="paragraph" style:parent-style-name="${parent}"><style:paragraph-properties ${value ? `style:vertical-align="${value}"` : ""}/></style:style>`;
  const paragraph = (name: string, tag = "p") => `<text:${tag} text:style-name="${name}">${name || "Default"}</text:${tag}>`;
  const input = createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:paragraph-properties style:vertical-align="bottom"/></style:default-style>${style("Parent", "top")}${style("Child", "", "Parent")}${style("NamedAuto", "auto", "Child")}${style("NamedBaseline", "baseline", "Child")}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Inherited", "", "Child")}${style("Middle", "middle", "Child")}${style("Auto", "auto", "Child")}${style("Baseline", "baseline", "Child")}</office:automatic-styles><office:body><office:text>${paragraph("")}${paragraph("Inherited")}${paragraph("Middle")}${paragraph("Auto")}${paragraph("Baseline")}${paragraph("NamedAuto")}${paragraph("NamedBaseline")}${paragraph("Inherited", "h")}${paragraph("")}${paragraph("Inherited")}</office:text></office:body></office:document-content>`)
  });
  const bytes = await convert(input, route), output = inspect(bytes);
  assert.ok(decode(readZipArchiveEntries(bytes).get("word/document.xml")).includes('<w:textAlignment w:val="auto"/>'));
  assert.deepEqual(output.map(p => p.textAlignment), ["bottom", "top", "center", "auto", "baseline", "auto", "baseline", "top", "bottom", "top"]);
  assert.deepEqual(output.map(p => p.text), ["Default", "Inherited", "Middle", "Auto", "Baseline", "NamedAuto", "NamedBaseline", "Inherited", "Default", "Inherited"]);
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
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.docx", sentinel);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.odt"], {filesystem, signal: controller.signal,
      limits: failure === "input limit" ? {maxInputBytes: 10} : failure === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write() {}}}), error => failure === "cancel publication" ? error === reason : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), sentinel);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.odt"]);
  } finally {await fs.destroy();}
});
