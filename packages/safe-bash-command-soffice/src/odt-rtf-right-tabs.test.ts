import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";
import { rtfTextSteps } from "./rtf-text.js";
import { docxFontFamilies } from "./docx-run-font.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route = "command", failure?: "output" | "cancel" | "stops" | "cycle") {
  const original = input.slice(), previous = encode("previous output"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const controller = new AbortController(), reason = new Error("cancel right-tab export");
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
  const result: {stops: [number, string][]; tabs: number}[] = [];
  let current = {stops: [] as [number, string][], tabs: 0}, alignment = "left";
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind !== "control") continue;
    if (token.name === "pard") {current = {stops: [], tabs: 0}; alignment = "left";}
    if (token.name === "tqr") alignment = "right";
    if (token.name === "tqc") alignment = "center";
    if (token.name === "tqdec") alignment = "decimal";
    // LibreOffice's RTF TX importer consumes and clears the stop attributes.
    if (token.name === "tx") {current.stops.push([token.parameter!, alignment]); alignment = "left";}
    if (token.name === "tab") current.tabs++;
    if (token.name === "par") result.push(current);
  }
  return result;
}

// Exact original ODTs from recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8
// exports and PDF/DOCX rereads. Effective DOCX stops (including named styles):
// direct/inherited/named right = right4800; mixed = left2400 + right4800.
// Recorded center exports/rereads likewise retain center4800 for direct/named
// and left2400 + center4800 for mixed stops. Their nine cases lose the center
// stop before the fix; the same nine left/right/no-stop controls pass.
// The independent 12pt paragraph-after spacing is excluded.
for (const [font, family] of [["arial", "Arial"], ["times", "Times New Roman"], ["courier", "Courier"]])
for (const mode of ["direct-right", "inherited-right", "named-right", "mixed", "direct-center", "named-center", "mixed-center", "left", "none"]) it(`exports recorded ${font} ${mode} body stops`, async () => {
  const fixture = mode.endsWith("center") ? `odt-rtf-center-tabs/${font}-${mode === "mixed-center" ? "mixed" : mode}` : mode === "left" || mode === "none" ? `odt-rtf-left-tabs/${font}-${mode === "left" ? "direct" : "none"}` : `odt-rtf-right-tabs/${font}-${mode}`;
  const output = await convert(new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.odt`, import.meta.url))));
  const alignment = mode.endsWith("center") ? "center" : "right";
  const stops = mode === "mixed" || mode === "mixed-center" ? [[2400, "left"], [4800, alignment]] : mode === "none" ? [] : [[4800, mode === "left" ? "left" : alignment]];
  const twoTabs = mode === "named-right" || mode === "named-center" || mode === "mixed" || mode === "mixed-center" || mode === "none";
  assert.deepEqual(await paragraphs(output), [1, twoTabs ? 2 : 1, 1].map(tabs => ({stops, tabs})));
  assert.ok(!new TextDecoder().decode(output).includes("\\qc"), "center tabs must not center the paragraph");
  const groups = new Map<number, number>(), fonts = new Map<number, number>(), colors = new Map<number, number>();
  const parser = rtfTextSteps(output.length);
  let step = parser.next(), text = "";
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "font-write") fonts.set(event.index, event.value);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") {
      text += event.value;
      if (event.value !== "\n") {
        assert.equal(docxFontFamilies[fonts.get(event.font) ?? 0], family);
        assert.equal(event.size, 18);
        assert.equal(event.color, 0x3466a3);
      }
    }
    step = parser.next(value);
  }
  assert.equal(text, twoTabs ? "First\t12.34\nSecond\t5.67\t89.01\nAgain\t890.12\n" : "First\t12.34\nReset\t5.67\nAgain\t890.12\n");
});

const stop = (position: number, type = "right") => `<style:tab-stop style:position="${position}pt" style:type="${type}"/>`;
const fixture = (stops: string, cycle = false) => createStoredZipArchive({
  "styles.xml": encode(`<office:document-styles><office:styles><style:style style:name="Base" style:family="paragraph"${cycle ? ' style:parent-style-name="Child"' : ""}><style:paragraph-properties><style:tab-stops>${stops}</style:tab-stops></style:paragraph-properties></style:style></office:styles></office:document-styles>`),
  "content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/></office:automatic-styles><office:body><office:text><text:p text:style-name="Child">A<text:tab/>B<text:tab/>C</text:p><text:p>A<text:tab/>B</text:p><text:p text:style-name="Child">A<text:tab/>B<text:tab/>C</text:p></office:text></office:body></office:document-content>')
});

it("preserves right-left-right stop order, twip rounding and paragraph resets through the file API", async () => {
  const output = await convert(fixture(stop(120) + stop(240, "left") + stop(300.03)), "file");
  const stops = [[2400, "right"], [4800, "left"], [6001, "right"]];
  assert.deepEqual(await paragraphs(output), [{stops, tabs: 2}, {stops: [], tabs: 1}, {stops, tabs: 2}]);
});

for (const alignments of [["center", "left", "right"], ["center", "right", "left"]]) it(`preserves ${alignments.join("-")} stops without alignment leakage through the file API`, async () => {
  const stops = alignments.map((alignment, i) => [120 * (i + 1), alignment] as const);
  const output = await convert(fixture(stops.map(([position, alignment]) => stop(position, alignment)).join("")), "file");
  const expected = stops.map(([position, alignment]) => [position * 20, alignment]);
  assert.deepEqual(await paragraphs(output), [{stops: expected, tabs: 2}, {stops: [], tabs: 1}, {stops: expected, tabs: 2}]);
  const controls = alignments[1] === "left" ? "\\tqc\\tx2400 \\tx4800 \\tqr\\tx7200 " : "\\tqc\\tx2400 \\tqr\\tx4800 \\tx7200 ";
  assert.ok(new TextDecoder().decode(output).includes(controls));
});

it("emits the full bounded list of 64 alternating center/right/left stops", async () => {
  const stops = Array.from({length: 64}, (_, i) => [i + 1, ["center", "right", "left"][i % 3]!] as const);
  const output = await convert(fixture(stops.map(([position, alignment]) => stop(position, alignment)).join("")));
  assert.deepEqual((await paragraphs(output))[0]!.stops, stops.map(([position, alignment]) => [position * 20, alignment]));
});

for (const failure of ["output", "cancel", "stops", "cycle"] as const) it(`keeps centered-tab source and existing RTF atomic on ${failure}`, async () => {
  await convert(fixture(failure === "stops" ? Array.from({length: 65}, (_, i) => stop(i + 1, "center")).join("") : stop(120, "center") + stop(240, "left"), failure === "cycle"), failure === "cancel" ? "file" : "command", failure);
});
