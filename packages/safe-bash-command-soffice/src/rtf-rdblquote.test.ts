import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import cases from "./rtf-rdblquote-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Both spellings retain U+201D.
const encode = (value: string) => new TextEncoder().encode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphs(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes);
  const root = parseXml(new TextDecoder().decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")));
  return [...elements(root)].filter(n => n.name === (format === "docx" ? "w:p" : "text:p"))
    .map(p => [...elements(p)].filter(n => n.children.length === 0).map(n => n.text).join(""));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const [name, body, expected] of [
  ["control word", String.raw`BEFORE\rdblquote AFTER.`, "BEFORE\u201dAFTER."],
  ["Unicode counterpart", String.raw`BEFORE\u8221?AFTER.`, "BEFORE\u201dAFTER."],
  ["fallback control", String.raw`\u8221\rdblquote X`, "\u201dX"],
  ["scoped fallback", String.raw`\uc2\u8221\rdblquote ?{\uc0\u8221\rdblquote }\u8221\rdblquote ?`, "\u201d\u201d\u201d\u201d"],
  ["hidden destination", String.raw`A{\*\unknown\rdblquote }B{\info\rdblquote }C\rdblquote `, "ABC\u201d"],
  ["escaped literals", String.raw`A\\rdblquote B\{\rdblquote \}C-D\~E`, "A\\rdblquote B{\u201d}C-D\u00a0E"],
  ["group ends fallback", String.raw`\uc2\u8221?{\rdblquote }X`, "\u201d\u201dX"],
  ["style resets", String.raw`{\b\rdblquote }\rdblquote \b\rdblquote \plain\rdblquote \pard\rdblquote `, "\u201d".repeat(5)],
  ["word boundary", String.raw`\rdblquote.\rdblquotes X\rdblquote  Y`, "”.X” Y"]
] as const) it(`decodes rdblquote ${name} with existing parser state`, () => {
  const input = encode(`{\\rtf1 ${body}}`), groups: number[] = [], runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  const steps = rtfTextSteps(input.length);
  let result = steps.next();
  while (!result.done) {
    const step = result.value;
    if (step.kind === "text") runs.push(step);
    if (step.kind === "group-write") groups[step.index] = step.value;
    result = steps.next(step.kind === "read" ? input[step.position] : step.kind === "group-read" ? groups[step.index] : undefined);
  }
  assert.equal(runs.map(run => run.value).join(""), expected);
  if (name === "style resets") assert.deepEqual(runs.map(run => run.bold), [true, false, true, false, false]);
});

for (const sample of cases) for (const route of ["byte", "file", "command"] as const)
it(`retains recorded ${sample.format} right double quote ${sample.spelling} (${route})`, async t => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--headless", "--convert-to", sample.format, "--outdir", "/output", "/input.rtf"];
  const result = route === "byte" ? await (sample.format === "docx" ? runSofficeCliSync : runSofficeCli)(args, files)
    : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
  assert.equal(result.exitCode, 0);
  const output = route === "byte" ? files.get(`/output/input.${sample.format}`)! : await readFuseFile(fs, `/output/input.${sample.format}`);
  assert.deepEqual(paragraphs(output, sample.format), sample.paragraphs);
  assert.deepEqual(route === "byte" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
});

for (const format of ["docx", "odt"]) for (const mode of ["success", "input limit", "output limit", "cancel", ...(format === "docx" ? ["publish"] : [])])
it(`keeps rdblquote ${format} conversion bounded and atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = cases.find(c => c.format === format && c.spelling === "control")!, input = encode(sample.rtf), saved = encode("previous output");
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {
      assert.ok(args[3] <= (format === "docx" ? 16384 : 65536));
      if (mode === "cancel") controller.abort(failure);
      return backing.read(...args);
    },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {
      assert.ok(args[3].length <= 16384);
      return backing.write!(...args);
    },
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  const operation = runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(paragraphs(await readFuseFile(backing, `/input.${format}`), format), sample.paragraphs);
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
  }
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.rtf"]);
});
