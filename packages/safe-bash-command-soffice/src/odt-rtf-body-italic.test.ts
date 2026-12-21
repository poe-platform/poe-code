import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route = "command", failure?: "output" | "cancel") {
  const original = input.slice(), previous = encode("previous output"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const controller = new AbortController(), reason = new Error("cancel paragraph-italic export");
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
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    const limits = failure === "output" ? {maxOutputBytes: 1} : {};
    const execute = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io});
    if (failure) await assert.rejects(execute, error => failure === "cancel" ? error === reason
      : error instanceof Error && error.message.includes("limit"));
    else assert.equal((await execute()).exitCode, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), original);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
    assert.equal(scratch.size, 0);
    const output = await readFuseFile(backing, "/input.rtf");
    if (failure) assert.deepEqual(output, previous);
    return output;
  } finally {await backing.destroy();}
}

async function paragraphs(output: Uint8Array) {
  let italic = false, current: {text: string; italic: boolean; runs: [string, boolean][]} | undefined;
  const stack: boolean[] = [], result: NonNullable<typeof current>[] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push(italic);
    if (token.kind === "close") italic = stack.pop()!;
    if (token.kind === "byte" && current) {
      const text = String.fromCharCode(token.byte);
      current.text += text;
      current.runs.push([text, italic]);
    }
    if (token.kind !== "control") continue;
    if (token.name === "plain") italic = false;
    if (token.name === "i") italic = token.parameter !== 0;
    if (token.name === "pard") current = {text: "", italic: false, runs: []};
    if (!current) continue;
    if (token.name === "line") {current.text += "\n"; current.runs.push(["\n", italic]);}
    if (token.name === "par") {current.italic = italic; result.push(current); current = undefined;}
  }
  return result;
}

// Paragraph marks come from recorded actual WASM RTF-to-DOCX rereads.
// Default/named/reset marks are italic; automatic direct and normal are plain.
// Identical edits of the empty run expose three visible losses; adding only i1
// to the outer preamble repairs each edited page at 144/288/576 DPI.
// Visible run groups below are byte-for-byte pre-fix output, already correct.
const recorded: {cases: {name: string; sha256: string; paragraphs: {text: string; italic: boolean; runs: string}[]}[]} =
  JSON.parse(await readFile(new URL("./fixtures/odt-rtf-body-italic/recorded.json", import.meta.url), "utf8"));
for (const sample of recorded.cases) it(`preserves recorded italic paragraph marks: ${sample.name}`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-body-italic/${sample.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.sha256);
  const output = await convert(source);
  const runs = new TextDecoder().decode(output).split("{\\pard").slice(1).map(paragraph => {
    const end = paragraph.indexOf("\\par}"), start = paragraph.indexOf("{");
    return start >= 0 && start < end ? paragraph.slice(start, end) : "";
  });
  assert.deepEqual(runs, sample.paragraphs.map(paragraph => paragraph.runs));
  assert.deepEqual((await paragraphs(output)).map(({text, italic}) => ({text, italic})), sample.paragraphs.map(({text, italic}) => ({text, italic})));
});

function authored() {
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>
      <style:default-style style:family="paragraph"><style:text-properties fo:font-style="italic"/></style:default-style>
      <style:style style:name="Normal" style:family="paragraph"><style:text-properties fo:font-style="normal"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Normal"/>
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>
      <style:style style:name="Direct" style:family="paragraph" style:parent-style-name="Child"><style:text-properties fo:font-style="italic"/></style:style>
      <style:style style:name="Reset" style:family="paragraph"><style:text-properties fo:font-style="normal"/></style:style>
      <style:style style:name="Plain" style:family="text"><style:text-properties fo:font-style="normal"/></style:style>
      <style:style style:name="Italic" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
    </office:automatic-styles><office:body><office:text>
      <text:p>A<text:span text:style-name="Plain">B<text:line-break/></text:span></text:p>
      <text:p text:style-name="Direct">C</text:p><text:p text:style-name="Direct"/>
      <text:p text:style-name="Reset">D</text:p><text:p text:style-name="Reset"></text:p>
      <text:p text:style-name="Normal"><text:span text:style-name="Italic">E<text:line-break/></text:span></text:p>
      <text:p/>
    </office:text></office:body></office:document-content>`)
  });
}
it("keeps marks independent of final runs, named resets and adjacent automatic overrides through the file API", async () => {
  const actual = await paragraphs(await convert(authored(), "file"));
  assert.deepEqual(actual.map(paragraph => paragraph.italic), [true, false, false, true, true, false, true]);
  assert.deepEqual(actual.map(paragraph => paragraph.runs), [
    [["A", true], ["B", false], ["\n", false]], [["C", true]], [], [["D", false]], [], [["E", true], ["\n", true]], []
  ]);
});
for (const failure of ["output", "cancel"] as const) it(`keeps italic paragraph export bounded and atomic on ${failure}`, async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-body-italic/italic-named-empty.odt", import.meta.url)));
  await convert(source, failure === "cancel" ? "file" : "command", failure);
});

// Actual WASM keeps one normal-posture boundary for both ForcePlain inputs.
// Empty-style, anonymous and flat controls have none. Adding only scoped i0
// to the failing exports made glyph traces and 144/288/576 DPI pages exact.
const boundaries: {cases: {name: string; sha256: string; body: string}[]} =
  JSON.parse(await readFile(new URL("./fixtures/odt-rtf-normal-span/recorded.json", import.meta.url), "utf8"));
for (const sample of boundaries.cases) it(`preserves recorded normal-italic run boundaries: ${sample.name}`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-normal-span/${sample.name}.odt`, import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.sha256);
  const output = await convert(source);
  const paragraph = new TextDecoder().decode(output).split("{\\pard")[1]!;
  assert.equal(paragraph.slice(paragraph.indexOf("\\fi0 ") + 5, paragraph.indexOf("\\par}")), sample.body);
  assert.deepEqual((await paragraphs(output)).map(({text, italic}) => ({text, italic})), [{text: "First Plain Face Last", italic: false}]);
});

it("restores unspecified posture after nested spans without inventing normal formatting", async () => {
  const input = createStoredZipArchive({"content.xml": encode(`<office:document-content><office:automatic-styles>
    <style:style style:name="Normal" style:family="text"><style:text-properties fo:font-style="normal"/></style:style>
    <style:style style:name="Italic" style:family="text"><style:text-properties fo:font-style="italic"/></style:style>
    <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
    <style:style style:name="Empty" style:family="text"/>
    </office:automatic-styles><office:body><office:text><text:p>First <text:span text:style-name="Empty">plain</text:span> <text:span>text</text:span> <text:span text:style-name="Normal">Pla<text:span>in</text:span> </text:span><text:span text:style-name="Bold">Bold <text:span text:style-name="Italic">both</text:span> bold</text:span> Last</text:p></office:text></office:body></office:document-content>`)});
  const output = new TextDecoder().decode(await convert(input, "file"));
  assert.ok(output.includes("First plain text {\\b0\\i0\\fs24\\f1 Plain }{\\b1\\i0\\fs24\\f1 Bold }{\\b1\\i1\\fs24\\f1 both}{\\b1\\i0\\fs24\\f1  bold} Last\\par}"), output);
});

for (const failure of ["output", "cancel"] as const) it(`keeps normal-span export bounded and atomic on ${failure}`, async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-normal-span/plain-boundary-split-plain.odt", import.meta.url)));
  await convert(source, failure === "cancel" ? "file" : "command", failure);
});

it("preserves the recorded automatic italic and reset paragraphs around explicit normal spans", async () => {
  // This input's RTF was identical before and after the paragraph-mark fix.
  const source = new Uint8Array(await readFile(new URL("./fixtures/odt-rtf-normal-span/italic-direct-mixed.odt", import.meta.url)));
  assert.equal(createHash("sha256").update(source).digest("hex"), "ca38b379fe28434f4c7adc8d5094d9f10af0982e624fa686187a5b651e7f9d27");
  const output = await convert(source);
  const bodies = new TextDecoder().decode(output).split("{\\pard").slice(1).map(paragraph =>
    paragraph.slice(paragraph.indexOf("\\fi0 ") + 5, paragraph.indexOf("\\par}")));
  assert.deepEqual(bodies, [
    "{\\b0\\i1\\fs24\\f1 First }{\\b0\\i0\\fs24\\f1 Plain }{\\b0\\i1\\fs24\\f1 Face }{\\b0\\i1\\fs24\\f1 Last}",
    "First {\\b0\\i0\\fs24\\f1 Plain }{\\b0\\i1\\fs24\\f1 Face }Last",
    "{\\b0\\i1\\fs24\\f1 First }{\\b0\\i0\\fs24\\f1 Plain }{\\b0\\i1\\fs24\\f1 Face }{\\b0\\i1\\fs24\\f1 Last}"
  ]);
  assert.deepEqual((await paragraphs(output)).map(paragraph => paragraph.italic), [false, false, false]);
});
