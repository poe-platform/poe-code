import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { renderRtf, tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route = "command", failure?: "output" | "cancel" | "stops" | "cycle") {
  const original = input.slice(), previous = encode("previous output"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const controller = new AbortController(), reason = new Error("cancel tab-stop export");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.odt", input);
    await writeFuseFile(backing, "/input.rtf", previous);
    if (failure === "cancel") {
      const publish = fs.publish!.bind(fs);
      fs.publish = (parent, name, chunks, options) => publish(parent, name, (async function* () {
        for await (const bytes of chunks) {controller.abort(reason); yield bytes;}
      })(), options);
    }
    const args = ["--headless", "--convert-to", "rtf", "/input.odt"];
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}};
    const limits = failure === "output" ? {maxOutputBytes: 1} : {};
    const execute = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure === "stops" || failure === "cycle") {
      assert.equal((await execute()).exitCode, 1);
      assert.ok(diagnostic.includes(failure === "stops" ? "more than 64 stops" : "inheritance cycle"), diagnostic);
    } else if (failure) await assert.rejects(execute, error => failure === "cancel" ? error === reason
      : error instanceof Error && error.message.includes("limit"));
    else assert.equal((await execute()).exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
    assert.equal(scratch.size, 0);
    const output = await readFuseFile(backing, "/input.rtf");
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await backing.destroy();}
}
async function paragraphs(output: Uint8Array) {
  const result: {stops: number[]; tabs: number}[] = [];
  let current = {stops: [] as number[], tabs: 0};
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "pard") current = {stops: [], tabs: 0};
    if (token.name === "tx") current.stops.push(token.parameter!);
    if (token.name === "tab") current.tabs++;
    if (token.name === "par") result.push(current);
  }
  return result;
}

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8 RTF exports, reopened to
// DOCX and PDF: direct/named stops are effective left 4800 twips in all three
// paragraphs (named stops live in DOCX Base style). Default-style custom lists
// are ignored, like no-stop controls. Inline tabs, 18pt fonts and blue text
// survive both routes. The separate 12pt after-spacing difference is excluded.
for (const font of ["arial", "times", "courier"])
for (const origin of ["direct", "named", "default-ignored", "none"]) it(`exports recorded ${font} ${origin} body left stops`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-left-tabs/${font}-${origin}.odt`, import.meta.url)));
  const output = await convert(input);
  const stops = origin === "direct" || origin === "named" ? [4800] : [];
  assert.deepEqual(await paragraphs(output), [1, origin === "direct" ? 1 : 2, 1].map(tabs => ({stops, tabs})));
  let text = "";
  for await (const bytes of renderRtf(toByteSource(output), {format: "text", signal: new AbortController().signal})) text += new TextDecoder().decode(bytes);
  assert.equal(text.trim(), origin === "direct" ? "First\t12.34\nReset\t5.67\nAgain\t890.12" : "First\t12.34\nSecond\t5.67\t89.01\nAgain\t890.12");
  const rtf = new TextDecoder().decode(output);
  assert.ok(rtf.includes("\\fs36"));
  assert.ok(rtf.includes("\\red52\\green102\\blue163;"));
});

// Fresh recorded WASM RTF exports/rereads retain Base's left 4800 in all
// three paragraphs through both named and automatic empty child lists.
// An absent list also inherits; a nonempty child list replaces only the middle.
for (const font of ["arial", "times", "courier"])
for (const child of ["child-inherit", "child-empty", "direct-empty", "child-120"]) it(`exports recorded ${font} ${child} left-stop inheritance`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-left-tabs/${font}-${child}.odt`, import.meta.url)));
  const output = await convert(input);
  assert.deepEqual(await paragraphs(output), [
    {stops: [4800], tabs: 1},
    {stops: [child === "child-120" ? 2400 : 4800], tabs: 2},
    {stops: [4800], tabs: 1}
  ]);
});

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"';
const stop = (position: number, type = "left") => `<style:tab-stop style:position="${position}pt" style:type="${type}"/>`;
const fixture = (stops: string, cycle = false) => createStoredZipArchive({
  "styles.xml": encode(`<office:document-styles ${ns}><office:styles><style:style style:name="Base" style:family="paragraph"${cycle ? ' style:parent-style-name="Child"' : ""}><style:paragraph-properties><style:tab-stops>${stops}</style:tab-stops></style:paragraph-properties></style:style></office:styles></office:document-styles>`),
  "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/><style:style style:name="Reset" style:family="paragraph" style:parent-style-name="Base"><style:paragraph-properties><style:tab-stops/></style:paragraph-properties></style:style></office:automatic-styles><office:body><office:text>${["Child", "Reset", "Child", ""].map(style => `<text:p text:style-name="${style}">A<text:tab/>B</text:p>`).join("")}</office:text></office:body></office:document-content>`)
});
it("keeps inherited left stops through empty mixed lists without leaking to unstyled paragraphs through the file API", async () => {
  const output = await convert(fixture(stop(120) + stop(240, "right")), "file");
  assert.deepEqual(await paragraphs(output), [[2400, 4800], [2400, 4800], [2400, 4800], []].map(stops => ({stops, tabs: 1})));
});
for (const failure of ["output", "cancel", "stops", "cycle"] as const) it(`keeps source and existing RTF atomic on ${failure}`, async () => {
  await convert(fixture(failure === "stops" ? Array.from({length: 65}, (_, i) => stop(i + 1)).join("") : stop(240), failure === "cycle"), "command", failure);
});
