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
  const controller = new AbortController(), reason = new Error("cancel paragraph-size export");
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
  let state = {size: 24}, current: {text: string; size: number; after: number; runs: [string, number][]} | undefined;
  const stack: typeof state[] = [], result: NonNullable<typeof current>[] = [];
  for await (const token of tokenizeRtf(toByteSource(output), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push({...state});
    if (token.kind === "close") state = stack.pop()!;
    if (token.kind === "byte" && current) {
      const text = String.fromCharCode(token.byte);
      current.text += text;
      current.runs.push([text, state.size / 2]);
    }
    if (token.kind !== "control") continue;
    if (token.name === "plain") state.size = 24;
    if (token.name === "fs") state.size = token.parameter!;
    if (token.name === "pard") current = {text: "", size: 12, after: 0, runs: []};
    if (!current) continue;
    if (token.name === "sa") current.after = token.parameter!;
    if (token.name === "line") {current.text += "\n"; current.runs.push(["\n", state.size / 2]);}
    if (token.name === "par") {current.size = state.size / 2; result.push(current); current = undefined;}
  }
  return result;
}

// Compact paragraph properties from recorded Matbee 2.7.2 / LibreOffice WASM
// 24.8.8 RTF-to-DOCX rereads. The original ODT inputs retain their exact bytes.
// Size-only preamble diagnostics repair Arial/Times at 144/288/576 DPI;
// Courier's independent family discrepancy is outside these size assertions.
const recorded: {name: string; paragraphs: {text: string; size: number; after: number}[]}[] =
  JSON.parse(await readFile(new URL("./fixtures/odt-rtf-body-size/recorded.json", import.meta.url), "utf8"));
for (const sample of recorded) it(`preserves recorded paragraph-mark sizes: ${sample.name}`, async () => {
  const source = new Uint8Array(await readFile(new URL(`./fixtures/odt-rtf-body-size/${sample.name}.odt`, import.meta.url)));
  const actual = await paragraphs(await convert(source));
  assert.deepEqual(actual.map(({text, size, after}) => ({text, size, after})), sample.paragraphs);
  for (const [index, paragraph] of actual.entries()) {
    const expectedSize = sample.paragraphs[index]!.size;
    assert.deepEqual(paragraph.runs, Array.from(paragraph.text, text => [text,
      text === "\n" && sample.name.includes("break8") ? 8
        : text === "\n" && (sample.name.includes("break36") || sample.name.includes("space36")) ? 36 : expectedSize]));
  }
});

function authored(defaultSize?: number) {
  const text = '<text:span text:style-name="Small">X</text:span><text:span text:style-name="Big"><text:line-break/></text:span>';
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles><office:styles>${defaultSize === undefined ? "" : `<style:default-style style:family="paragraph"><style:text-properties fo:font-size="${defaultSize}pt"/></style:default-style>`}<style:style style:name="Base" style:family="paragraph"><style:text-properties fo:font-size="24pt"/></style:style></office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content><office:automatic-styles><style:style style:name="Child" style:family="paragraph" style:parent-style-name="Base"/><style:style style:name="Direct" style:family="paragraph" style:parent-style-name="Child"><style:text-properties fo:font-size="17.5pt"/></style:style><style:style style:name="Small" style:family="text"><style:text-properties fo:font-size="8pt"/></style:style><style:style style:name="Big" style:family="text"><style:text-properties fo:font-size="36pt"/></style:style></office:automatic-styles><office:body><office:text>${["", ' text:style-name="Child"', ' text:style-name="Direct"'].map(style => `<text:p${style}>${text}</text:p><text:p${style}/><text:p${style}></text:p>`).join("")}<text:p>Reset</text:p></office:text></office:body></office:document-content>`)
  });
}
// The recorded direct/reset cases in odt-rtf-paragraph-family.test.ts establish
// the named/default mark origin; visible span and break overrides remain below.
for (const defaultSize of [undefined, 12, 18]) it(`keeps default/named paragraph sizes with automatic run overrides (${defaultSize ?? "absent"})`, async () => {
  const actual = await paragraphs(await convert(authored(defaultSize), "file"));
  assert.deepEqual(actual.map(p => p.size), [defaultSize ?? 12, 24, 24].flatMap(size => [size, size, size]).concat(defaultSize ?? 12));
  assert.deepEqual(actual.map(p => p.runs), [0, 1, 2].flatMap(() => [[["X", 8], ["\n", 36]], [], []]).concat([Array.from("Reset", text => [text, defaultSize ?? 12])]));
});
for (const failure of ["output", "cancel"] as const) it(`keeps paragraph-size source and output atomic on ${failure}`, async () => {
  await convert(authored(18), failure === "cancel" ? "file" : "command", failure);
});
