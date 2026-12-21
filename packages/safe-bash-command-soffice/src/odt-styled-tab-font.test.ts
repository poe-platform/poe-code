import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli } from "./index.js";
import { docxFontFamilies, docxRunFont } from "./docx-run-font.js";
import { rtfTextSteps } from "./rtf-text.js";

const encode = (text: string) => new TextEncoder().encode(text);
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(attr => attr.localName === name)?.value;
function inspect(bytes: Uint8Array, format: "docx" | "rtf") {
  const result: {text: string; size: number; family: string | undefined; color: string}[] = [];
  if (format === "docx") {
    const document = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
    for (const run of [...elements(document)].filter(node => node.localName === "r")) {
      const properties = run.children.find(node => node.localName === "rPr")?.children ?? [];
      const property = (name: string) => properties.find(node => node.localName === name);
      for (const child of run.children) {
        const text = child.localName === "tab" ? "\t" : child.localName === "t" ? child.text : "";
        for (const char of text) result.push({text: char, size: Number(attribute(property("sz"), "val")) / 2,
          family: docxRunFont(attribute(property("rFonts"), "ascii")), color: attribute(property("color"), "val") ?? ""});
      }
    }
  } else {
    const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>(), fonts = new Map<number, number>();
    let step = parser.next();
    while (!step.done) {
      const event = step.value;
      let value: number | undefined;
      if (event.kind === "read") value = bytes[event.position];
      else if (event.kind === "group-write") groups.set(event.index, event.value);
      else if (event.kind === "group-read") value = groups.get(event.index);
      else if (event.kind === "color-write") colors.set(event.index, event.value);
      else if (event.kind === "color-read") value = colors.get(event.index);
      else if (event.kind === "font-write") fonts.set(event.index, event.value);
      else if (event.kind === "text") for (const text of event.value) if (text !== "\n") result.push({text, size: event.size,
        family: docxFontFamilies[fonts.get(event.font) ?? 0], color: event.color.toString(16).padStart(6, "0").toUpperCase()});
      step = parser.next(value);
    }
  }
  return result;
}
async function convert(input: Uint8Array, format: "docx" | "rtf", route = "command", failure?: "cancel" | "output") {
  const original = input.slice(), previous = encode("previous output"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  const controller = new AbortController(), reason = new Error("cancel styled tab export");
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, `/input.${format}`, previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const args = ["--headless", "--convert-to", format, "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const limits = failure === "output" ? {maxOutputBytes: 1} : {};
    const execute = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, error => failure === "cancel" ? error === reason : error instanceof Error && error.message.includes("limit"));
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", `input.${format}`].sort());
    assert.equal(scratch.size, 0);
    const output = await readFuseFile(backing, `/input.${format}`);
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await backing.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2 / LibreOffice WASM 24.8.8:
// all three ODT settings export four 36pt Courier tabs, with 12pt neighbors.
// RTF font properties were also verified by actual WASM rereads to DOCX.
// Saved-format normalization and RTF tab-stop positions are separate from these
// semantic assertions; no comparison to the original ODT geometry is made here.
for (const format of ["docx", "rtf"] as const)
for (const flag of ["absent", "false", "true"])
for (const [kind, mark] of [["tab", "\t"], ["nbsp", "\u00a0"], ["space", " "], ["letter", "X"], ["plain", " "]]) {
  it(`retains recorded ${kind} font properties in ${format}, setting ${flag}`, async () => {
    const folder = kind === "tab" ? "odt-styled-tab-font" : "odt-first-line-blank-height";
    const input = new Uint8Array(await readFile(new URL(`./fixtures/${folder}/odt-blank-line-height-${kind}-${flag}.odt`, import.meta.url)));
    assert.deepEqual(inspect(await convert(input, format), format), [...`A${mark}BC${mark}DResetA${mark}BC${mark}D`]
      .map(text => ({text, size: kind !== "plain" && text === mark ? 36 : 12, family: "Courier", color: "3466A3"})));
  });
}

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
const style = (name: string, family: string, properties = "", parent = "") => `<style:style style:name="${name}" style:family="${family}"${parent ? ` style:parent-style-name="${parent}"` : ""}><style:text-properties ${properties}/></style:style>`;
function document(size: number) {
  const marked = '<text:tab/><text:s/>\u00a0X<text:tab></text:tab>';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:default-style style:family="paragraph"><style:text-properties fo:font-size="10pt" fo:font-family="Courier New" fo:color="#3466A3"/></style:default-style>${style("Base", "paragraph", 'fo:font-size="14pt"')}${style("Child", "paragraph", "", "Base")}${style("Large", "text", `fo:font-size="${size}pt"`)}${style("Inherited", "text", "", "Large")}</office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>${style("Direct", "text", 'fo:font-size="18pt"', "Large")}</office:automatic-styles><office:body><office:text><text:p>${marked}</text:p><text:p text:style-name="Child">${marked}<text:span text:style-name="Inherited">${marked}<text:span text:style-name="Direct">${marked}</text:span>${marked}</text:span>${marked}</text:p><text:p>${marked}</text:p></office:text></office:body></office:document-content>`)
  });
}
for (const format of ["docx", "rtf"] as const)
for (const size of [9, 24, 42.5]) it(`resolves defaults, parents, direct overrides and nested resets at ${size}pt in ${format}`, async () => {
  const expected = [10, 14, size, 18, size, 14, 10].flatMap(size => [..."\t \u00a0X\t"].map(text => ({text, size, family: "Courier", color: "3466A3"})));
  assert.deepEqual(inspect(await convert(document(size), format), format), expected);
});
for (const format of ["docx", "rtf"] as const) {
  it(`preserves styled tabs through the ${format} file SDK`, async () => {
    assert.deepEqual(inspect(await convert(document(24), format, "file"), format), inspect(await convert(document(24), format), format));
  });
  for (const failure of ["cancel", "output"] as const) it(`keeps styled-tab ${format} output atomic on ${failure}`, async () => {
    await convert(document(24), format, "command", failure);
  });
}
