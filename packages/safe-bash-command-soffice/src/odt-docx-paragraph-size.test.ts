import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";

const child = (node: XmlElement | undefined, name: string) => node?.children.find(n => n.localName === name);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
const size = (properties: XmlElement | undefined) => {
  const value = attr(child(properties, "sz"), "val");
  return value === undefined ? undefined : Number(value) / 2;
};
const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route = "command", failure?: "output" | "cancel") {
  const original = input.slice(), previous = encode("previous output"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const controller = new AbortController(), reason = new Error("cancel paragraph-size export");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, "/input.docx", previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const args = ["--headless", "--convert-to", "docx", "/input.odt"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const limits = failure === "output" ? {maxOutputBytes: 1} : {};
    const execute = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, error => failure === "cancel" ? error === reason
      : error instanceof Error && error.message.includes("limit"));
    else assert.equal((await execute()).exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.odt"]);
    assert.equal(scratch.size, 0);
    const output = await readFuseFile(backing, "/input.docx");
    if (failure) {assert.deepEqual(output, previous); return [];}
    const parts = readZipArchiveEntries(output);
    const document = parseXml(new TextDecoder().decode(parts.get("word/document.xml")));
    return child(document, "body")!.children.filter(node => node.localName === "p");
  } finally {await backing.destroy();}
}

// Resolved mark sizes from recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8
// ODT-to-DOCX exports. Original input bytes are shared with the RTF regressions,
// but DOCX includes automatic paragraph overrides (24/12/24 and 12/24/12).
// Recorded family-restored diagnostics still differ until these sizes are set;
// both corrections match full WASM pages at 144/288/576 DPI. No live oracle here.
// Visible runs and break counts are the unchanged original export controls.
const recorded: {fixture: string; paragraphs: {size: number; runs: [string, number, string][]; breaks: number}[]}[] =
  JSON.parse(await readFile(new URL("./fixtures/odt-docx-paragraph-size.json", import.meta.url), "utf8"));
for (const sample of recorded) it(`preserves recorded DOCX paragraph-mark sizes: ${sample.fixture}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${sample.fixture}`, import.meta.url)));
  const actual = await convert(input);
  assert.deepEqual(actual.map(paragraph => ({
    size: size(child(child(paragraph, "pPr"), "rPr")),
    runs: paragraph.children.filter(run => run.localName === "r" && child(run, "t")).map(run => [
      child(run, "t")!.text, size(child(run, "rPr")), attr(child(child(run, "rPr"), "rFonts"), "ascii")
    ]),
    breaks: paragraph.children.filter(run => run.localName === "r" && child(run, "br")).length
  })), sample.paragraphs);
});

function authored() {
  return createStoredZipArchive({
    "styles.xml": encode('<office:document-styles><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="12pt"/></style:default-style><style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style></office:styles></office:document-styles>'),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Direct" style:family="paragraph" style:parent-style-name="Base"><style:text-properties fo:font-size="17.5pt"/></style:style><style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="8pt"/></style:style><style:style style:name="Big" style:family="text"><style:text-properties fo:font-size="36pt"/></style:style></office:automatic-styles><office:body><office:text>${["Base", "Direct", ""].map(name => `<text:p text:style-name="${name}"><text:span text:style-name="Small">X</text:span><text:span text:style-name="Big"><text:line-break/></text:span></text:p>`).join("")}</office:text></office:body></office:document-content>`)
  });
}
it("keeps ordinary mark sizes separate from visible spans and independently styled breaks (file)", async () => {
  const paragraphs = await convert(authored(), "file");
  assert.deepEqual(paragraphs.map(p => size(child(child(p, "pPr"), "rPr"))), [24, 17.5, 12]);
  assert.deepEqual(paragraphs.map(p => size(child(child(p, "r"), "rPr"))), [8, 8, 8]);
  // Changing the paragraph size must not change the independently styled break.
  const breaks = paragraphs.map(p => {
    const run = p.children.find(run => child(run, "br"));
    assert.ok(run);
    return child(run, "rPr");
  });
  assert.deepEqual(breaks[1], breaks[0]);
  assert.deepEqual(breaks[2], breaks[0]);
});
it("does not invent a mark size from an inline run when the paragraph has none", async () => {
  const input = createStoredZipArchive({"content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Big" style:family="text"><style:text-properties fo:font-size="36pt"/></style:style></office:automatic-styles><office:body><office:text><text:p><text:span text:style-name="Big">X</text:span><text:line-break/></text:p></office:text></office:body></office:document-content>')});
  const [paragraph] = await convert(input);
  assert.equal(size(child(child(paragraph, "pPr"), "rPr")), undefined);
  assert.equal(size(child(child(paragraph, "r"), "rPr")), 36);
});
for (const failure of ["output", "cancel"] as const) it(`keeps paragraph-size source and output atomic on ${failure}`, async () => {
  await convert(authored(), failure === "cancel" ? "file" : "command", failure);
});
