import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import cases from "./rtf-bullet-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. DOCX and ODT store U+2022. Both spellings also produced identical reference PDF pixels
// at 72/144/288 DPI. No live reference tool is used by these tests.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function paragraphs(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const root = parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  return [...elements(root)].filter(node => node.name === (format === "docx" ? "w:p" : "text:p")).map(text);
}

for (const [name, source, expected] of [
  ["control", String.raw`BEFORE\bullet AFTER.`, "BEFORE\u2022AFTER."],
  ["Unicode", String.raw`BEFORE\u8226?AFTER.`, "BEFORE\u2022AFTER."],
  ["delimiters", String.raw`\bullet.\bullet\bullet  X`, "\u2022.\u2022\u2022 X"],
  ["escaped literal and ordinary hyphen", String.raw`\\bullet - \{\bullet\}`, "\\bullet - {\u2022}"],
  ["hidden destinations and reset", String.raw`{\*\unknown HIDDEN\bullet}{\info\bullet}\bullet\par\pard\plain SECOND.`, "\u2022\nSECOND."],
  ["Unicode fallback", String.raw`\u8226\bullet X{\uc0\u8226\bullet}\u8226\bullet Y`, "\u2022X\u2022\u2022\u2022Y"],
  ["group terminates fallback", String.raw`\uc2\u8226?{\bullet}\bullet Z`, "\u2022\u2022\u2022Z"],
  ["unrecognized longer control", String.raw`A\bullets B`, "AB"]
] as const) it(`decodes bullet characters with ${name}`, () => {
  const input = encode(String.raw`{\rtf1 ${source}}`), groups = new Map<number, number>();
  const parser = rtfTextSteps(input.length), runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = input[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "text") runs.push(event);
    step = parser.next(value);
  }
  assert.equal(runs.map(run => run.value).join(""), expected);
});

// The synchronous byte writer and retained file writer are distinct implementations.
for (const sample of cases) for (const route of sample.format === "docx" ? ["sync", "file"] as const : ["file"] as const)
it(`preserves recorded bullet characters: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", sample.format, "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file conversion");
  const output = route === "sync" ? files.get(`/input.${sample.format}`)! : await readFuseFile(fs, `/input.${sample.format}`);
  assert.deepEqual(paragraphs(output, sample.format), sample.paragraphs);
  assert.deepEqual(input, original);
  assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const route of ["async", "command"] as const) for (const format of ["docx", "odt"])
it(`exposes bullet characters through ${route} ${format}`, async () => {
  const sample = cases.find(sample => sample.name === `${format}-control`)!;
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", format, "--outdir", "/output", "/input.rtf"];
  const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(paragraphs(route === "async" ? files.get(`/output/input.${format}`)! : await readFuseFile(fs, `/output/input.${format}`), format), sample.paragraphs);
  assert.deepEqual(input, original);
  assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const format of ["docx", "odt"]) for (const mode of ["success", "input limit", "output limit", "cancel", "output failure"])
it(`preserves source, bounded IO, cleanup and atomic ${format} output on ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(sample => sample.name === `${format}-control`)!;
  const input = encode(sample.rtf), saved = encode("previous output"), handles = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (mode === "output failure" && args[1]?.access === "write") throw failure;
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); handles.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); if (mode === "cancel") controller.abort(failure); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "output failure") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
  const execution = runSofficeFileCli(["--convert-to", format, "/input.rtf"], {
    filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}
  });
  if (mode === "success") {
    assert.equal((await execution).exitCode, 0);
    assert.deepEqual(paragraphs(await readFuseFile(backing, `/input.${format}`), format), sample.paragraphs);
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
  }
  assert.equal(handles.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.rtf"]);
});
