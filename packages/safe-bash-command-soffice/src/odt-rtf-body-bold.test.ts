import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { tokenizeRtf } from "safe-bash-command-unrtf";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
async function convert(input: Uint8Array, route = "command", failure?: "output" | "cancel") {
  const original = input.slice(), previous = encode("previous output"), backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const controller = new AbortController(), reason = new Error("cancel paragraph-bold export");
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
  let bold = false, current: {text: string; bold: boolean; runs: [string, boolean][]} | undefined;
  const stack: boolean[] = [], result: NonNullable<typeof current>[] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push(bold);
    if (token.kind === "close") bold = stack.pop()!;
    if (token.kind === "byte" && current) {
      const text = String.fromCharCode(token.byte);
      current.text += text;
      current.runs.push([text, bold]);
    }
    if (token.kind !== "control") continue;
    if (token.name === "plain") bold = false;
    if (token.name === "b") bold = token.parameter !== 0;
    if (token.name === "pard") current = {text: "", bold: false, runs: []};
    if (!current) continue;
    if (token.name === "line") {current.text += "\n"; current.runs.push(["\n", bold]);}
    if (token.name === "par") {current.bold = bold; result.push(current); current = undefined;}
  }
  return result;
}

// Recorded Matbee 2.7.2 / LibreOffice WASM 24.8.8 RTF-to-DOCX mark values.
// Named/default styles own marks; automatic direct/reset properties own runs.
// Adding only b1 to the three affected empty-run edit preambles matched the
// reference at 144/288/576 DPI. These exact ODT inputs need no live oracle.
const recorded: {name: string; text: string[]; marks: boolean[]; runs: boolean[]}[] =
  JSON.parse(await readFile(new URL("./fixtures/odt-rtf-body-bold/recorded.json", import.meta.url), "utf8"));
for (const sample of recorded) it(`preserves recorded body paragraph-mark bold: ${sample.name}`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-body-bold/${sample.name}.odt`, import.meta.url)));
  const actual = await paragraphs(await convert(source));
  assert.deepEqual(actual.map(paragraph => paragraph.text), sample.text);
  assert.deepEqual(actual.map(paragraph => paragraph.runs), sample.text.map((text, index) =>
    Array.from(text, character => [character, sample.runs[index]])));
  assert.deepEqual(actual.map(paragraph => paragraph.bold), sample.marks);
});

function authored() {
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>
      <style:default-style style:family="paragraph"><style:text-properties fo:font-weight="bold"/></style:default-style>
      <style:style style:name="Normal" style:family="paragraph"><style:text-properties fo:font-weight="normal"/></style:style>
      <style:style style:name="Child" style:family="paragraph" style:parent-style-name="Normal"/>
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles>
      <style:style style:name="Direct" style:family="paragraph" style:parent-style-name="Child"><style:text-properties fo:font-weight="bold"/></style:style>
      <style:style style:name="Reset" style:family="paragraph"><style:text-properties fo:font-weight="normal"/></style:style>
      <style:style style:name="Plain" style:family="text"><style:text-properties fo:font-weight="normal"/></style:style>
      <style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style>
    </office:automatic-styles><office:body><office:text>
      <text:p>A<text:span text:style-name="Plain">B<text:line-break/></text:span></text:p>
      <text:p text:style-name="Direct">C</text:p><text:p text:style-name="Direct"/>
      <text:p text:style-name="Reset">D</text:p><text:p text:style-name="Reset"></text:p>
      <text:p text:style-name="Normal"><text:span text:style-name="Bold">E<text:line-break/></text:span></text:p>
      <text:p/>
    </office:text></office:body></office:document-content>`)
  });
}
it("keeps marks independent of final runs, named resets and adjacent automatic overrides through the file API", async () => {
  const actual = await paragraphs(await convert(authored(), "file"));
  assert.deepEqual(actual.map(paragraph => paragraph.bold), [true, false, false, true, true, false, true]);
  assert.deepEqual(actual.map(paragraph => paragraph.runs), [
    [["A", true], ["B", false], ["\n", false]], [["C", true]], [], [["D", false]], [], [["E", true], ["\n", true]], []
  ]);
});
for (const failure of ["output", "cancel"] as const) it(`keeps paragraph-bold source and output atomic on ${failure}`, async () => {
  await convert(authored(), failure === "cancel" ? "file" : "command", failure);
});
