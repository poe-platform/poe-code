import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import cases from "./rtf-nonbreaking-hyphen-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. DOCX uses w:noBreakHyphen;
// ODT stores U+2011. Both spellings also produced identical reference PDF pixels
// at 72/144/288 DPI. No live reference tool is used by these tests.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "w:noBreakHyphen") return "\u2011";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function paragraphs(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const root = parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  return [...elements(root)].filter(node => node.name === (format === "docx" ? "w:p" : "text:p")).map(text);
}

for (const [name, source, expected] of [
  ["control", String.raw`BEFORE\_AFTER.`, "BEFORE\u2011AFTER."],
  ["Unicode", String.raw`BEFORE\u8209?AFTER.`, "BEFORE\u2011AFTER."],
  ["escaped literal and ordinary hyphen", String.raw`\\_ _ - \{\_\}`, "\\_ _ - {\u2011}"],
  ["hidden destination and reset", String.raw`{\*\unknown HIDDEN\_}\_\par\pard\plain SECOND.`, "\u2011\nSECOND."],
  ["Unicode fallback", String.raw`\u8209\_X{\uc0\u8209\_}\u8209\_Y`, "\u2011X\u2011\u2011\u2011Y"],
  ["group terminates fallback", String.raw`\uc2\u8209?{\_}\_Z`, "\u2011\u2011\u2011Z"]
] as const) it(`decodes nonbreaking hyphens with ${name}`, () => {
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
it(`preserves recorded nonbreaking hyphens: ${sample.name} (${route})`, async t => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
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
it(`exposes nonbreaking hyphens through ${route} ${format}`, async t => {
  const sample = cases.find(sample => sample.name === `${format}-control`)!;
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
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

for (const format of ["docx", "odt"]) for (const mode of ["success", "input limit", "output limit", "cancel", format === "docx" ? "publish" : "output open"])
it(`preserves source, bounded IO, cleanup and atomic ${format} output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = cases.find(sample => sample.name === `${format}-control`)!;
  const input = encode(sample.rtf), saved = encode("previous output"), scratch = new Set<unknown>();
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {if (mode === "output open" && args[1]?.access === "write") throw failure; const handle = await backing.open(...args); scratch.add(handle); return handle;},
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); scratch.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= (format === "docx" ? 16384 : 65536)); if (mode === "cancel") controller.abort(failure); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= (format === "docx" ? 16384 : 65536)); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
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
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.rtf"]);
});
