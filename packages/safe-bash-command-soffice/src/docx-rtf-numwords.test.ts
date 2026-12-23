import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numwords/${name}.docx`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") runs.push(event);
    step = parser.next(value);
  }
  return {runs, text: runs.map(run => run.value).join("")};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return files.get("/input.rtf")!;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Both DOCX encodings export live NUMWORDS with cache 0. Independent WASM
// RTF-to-PDF rereads calculate 5, then 7 after appending only "Four five.".
for (const name of ["numwords-simple", "numwords-complex", "numwords-qualified-metadata"])
it(`exports a live NUMWORDS field with the recorded RTF cache (${name})`, async () => {
  const input = fixture(name), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
    assert.equal(rtf.split("\\fldinst NUMWORDS").length - 1, 1, rtf);
    assert.ok(!rtf.includes("\\fldlock"));
    assert.equal(inspect(output).text, "One two three.\nCount: 0\n");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 3))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(3))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function docx(body: string) {
  return createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
}
for (const complex of [false, true]) it(`keeps independent fields, empty caches, styles and table order through the SDK (${complex})`, async () => {
  const input = docx(`<w:p>${run("Before ", "<w:b/>")}${field(" numwords ", run("77"), complex)}${field("NUMWORDS", "", complex)}${run(" After", "<w:i/>")}</w:p>` +
    `<w:tbl><w:tr><w:tc><w:p>${field("NUMWORDS", run("stale ".repeat(3000)) + run("77"), complex)}</w:p></w:tc></w:tr></w:tbl><w:p>${run("End")}</w:p>`);
  const output = await convert(input), {runs, text} = inspect(output);
  assert.equal(decode(output).split("\\fldinst NUMWORDS").length - 1, 3);
  assert.ok(decode(output).includes("\\cell}") && decode(output).includes("\\row}"));
  assert.equal(text, "Before 00 After\n0End\n");
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), "Before ");
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), " After");
});
it("preserves field formatting and leaves unsupported fields opaque", async () => {
  const instructions = ["NUMWORDS EXTRA", "NUMWORDS \\* ROMAN", "NUMWORDS".padEnd(257), "UNKNOWN"];
  const input = docx(`<w:p>${field("NUMWORDS", run("77", '<w:b/><w:i/><w:sz w:val="36"/>'), false)}${run(" After ")}${instructions.flatMap(instruction => [false, true].map(complex => field(instruction, run("77"), complex))).join("")}</w:p>`);
  const output = await convert(input), {runs, text} = inspect(output);
  assert.equal(decode(output).split("\\fldinst").length - 1, 1);
  assert.equal(text, "0 After " + "77".repeat(instructions.length * 2) + "\n");
  assert.equal(runs.filter(run => run.bold && run.italic && run.size === 18).map(run => run.value).join(""), "0");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps NUMWORDS RTF output atomic and storage bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("numwords-complex"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputLimit = (await convert(input)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst NUMWORDS")) {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input);
    await writeFuseFile(backing, "/input.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
