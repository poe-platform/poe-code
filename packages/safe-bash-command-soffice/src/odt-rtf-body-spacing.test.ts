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
  const controller = new AbortController(), reason = new Error("cancel paragraph-spacing export");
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
  const result: {text: string; before: number; after: number; controls: [string, number | undefined][]}[] = [];
  let current: (typeof result)[number] | undefined;
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "byte" && current) current.text += String.fromCharCode(token.byte);
    if (token.kind !== "control") continue;
    if (token.name === "pard") current = {text: "", before: 0, after: 0, controls: []};
    if (!current) continue;
    if (["sa", "sb", "sl", "slmult"].includes(token.name)) current.controls.push([token.name, token.parameter]);
    if (token.name === "sb") current.before = token.parameter!;
    if (token.name === "sa") current.after = token.parameter!;
    if (token.name === "line") current.text += "\n";
    if (token.name === "par") {result.push(current); current = undefined;}
  }
  return result;
}

// Original ODT inputs and effective after values from recorded Matbee 2.7.2 /
// LibreOffice WASM 24.8.8 RTF exports, resolved through DOCX reread inheritance.
// All 15 reference RTF rereads match original ODT PDFs at 144/288/576 DPI.
// Before the fix, 12 positive cases lose their gaps; three zero controls match.
for (const font of ["arial", "times", "courier"])
for (const mode of ["default12", "named12", "direct12", "reset0", "zero"]) it(`preserves recorded ${font} ${mode} body after-spacing`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-body-after/${font}-${mode}.odt`, import.meta.url)));
  const actual = await paragraphs(await convert(input));
  assert.deepEqual(actual.map(({text, after}) => ({text, after})), ["First", "Middle", "Last"].map((text, index) =>
    ({text, after: mode === "zero" || mode === "reset0" && index === 1 ? 0 : 240})));
  assert.ok(actual.every(({before}) => before === 0));
});

// Recorded from the same WASM version: before-spacing survives even on the
// first paragraph. All 15 reference RTF rereads match their original ODT pages
// at 144/288/576 DPI; the three all-zero controls were already pixel-exact.
for (const font of ["arial", "times", "courier"])
for (const mode of ["default12", "named12", "direct12", "reset0", "zero"]) it(`preserves recorded ${font} ${mode} body before-spacing`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-body-before/${font}-${mode}.odt`, import.meta.url)));
  const actual = await paragraphs(await convert(input));
  assert.deepEqual(actual.map(({text, before, after}) => ({text, before, after})), ["First", "Middle", "Last"].map((text, index) =>
    ({text, before: mode === "zero" || mode === "reset0" && index === 1 ? 0 : 240, after: 0})));
  assert.deepEqual(actual.map(({controls}) => controls.filter(([name]) => name === "sb")), actual.map(({before}) => [["sb", before]]));
});

const boundaryInput = () => createStoredZipArchive({
  "content.xml": encode('<office:document-content><office:automatic-styles><style:style style:name="P" style:family="paragraph"><style:paragraph-properties fo:margin-top="7.03pt" fo:margin-bottom="12.03pt" fo:line-height="18pt"/></style:style><style:style style:name="Zero" style:family="paragraph" style:parent-style-name="P"><style:paragraph-properties fo:margin-top="0pt" fo:margin-bottom="0pt"/></style:style></office:automatic-styles><office:body><office:text><text:p text:style-name="P"><text:line-break/>A<text:line-break/>B<text:line-break/></text:p><text:p text:style-name="Zero">C</text:p><text:p>D</text:p><text:p text:style-name="P"/><text:p text:style-name="P">E</text:p></office:text></office:body></office:document-content>')
});

it("applies before/after-spacing once per ordinary paragraph, including hard breaks, empty paragraphs and zero resets", async () => {
  const actual = await paragraphs(await convert(boundaryInput(), "file"));
  assert.deepEqual(actual.map(({text, after}) => ({text, after})), [
    {text: "\nA\nB\n", after: 241}, {text: "C", after: 0}, {text: "D", after: 0}, {text: "", after: 241}, {text: "E", after: 241}
  ]);
  assert.deepEqual(actual.map(({controls}) => controls.filter(([name]) => name === "sa")), [[["sa", 241]], [["sa", 0]], [["sa", 0]], [["sa", 241]], [["sa", 241]]]);
  assert.deepEqual(actual.map(({before}) => before), [141, 0, 0, 141, 141]);
  assert.deepEqual(actual.map(({controls}) => controls.filter(([name]) => name === "sb")), [[["sb", 141]], [["sb", 0]], [["sb", 0]], [["sb", 141]], [["sb", 141]]]);
  // Existing fixed line spacing survives independently of both margins.
  assert.deepEqual(actual.map(({controls}) => controls.filter(([name]) => name !== "sa" && name !== "sb")), [
    [["sl", -360], ["slmult", 0]], [["sl", -360], ["slmult", 0]], [], [["sl", -360], ["slmult", 0]], [["sl", -360], ["slmult", 0]]
  ]);
});

for (const failure of ["output", "cancel"] as const) it(`keeps spacing source and existing output atomic on ${failure}`, async () => {
  await convert(boundaryInput(), failure === "cancel" ? "file" : "command", failure);
});
