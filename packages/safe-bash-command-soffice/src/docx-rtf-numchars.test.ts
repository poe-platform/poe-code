import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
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

// Recorded direct @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0 Emscripten: both encodings and qualified app.xml controls
// export {\field\fldlock{\*\fldinst  NUMCHARS }{\fldrslt 0}}. WASM PDF reread shows 22,
// then 32 after appending only "Four five." before the final RTF group close.
// RTF input evaluation is deliberately not the oracle for these export tests.
for (const name of ["simple", "complex", "metadata"]) it(`exports the recorded live NUMCHARS field (${name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-numchars/${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/output/input.rtf"), rtf = decode(output);
    assert.equal(rtf.split("{\\*\\fldinst NUMCHARS}").length - 1, 1, rtf);
    assert.ok(rtf.includes("{\\field\\fldlock"), rtf);
    assert.equal(inspect(output).text.trim(), "One two three.\nCount: 0");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const files = new Map<string, Uint8Array>([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return files.get("/input.rtf")!;
}

for (const complex of [false, true]) it(`keeps independent fields, split/empty caches and surrounding styles (${complex})`, async () => {
  const prefix = "a".repeat(16383) + "🚀é ";
  const output = await convert(`<w:p>${run(prefix, "<w:b/>")}${field(" numchars ", run("7".repeat(17000), "<w:b/>") + run("77", "<w:i/>"), complex)}${field("NUMCHARS", "", complex)}${run(" End", "<w:u w:val=\"single\"/>")}</w:p>`);
  const {runs, text} = inspect(output);
  assert.equal(decode(output).split("{\\*\\fldinst NUMCHARS}").length - 1, 2, decode(output));
  assert.equal(text.trim(), `${prefix}00 End`);
  const digits = runs.filter(run => run.value === "0");
  assert.equal(digits.length, 2);
  assert.equal(Boolean(digits[0]!.italic), !complex);
  assert.equal(Boolean(digits[1]!.italic), false);
  assert.ok(runs.filter(run => run.value === "a").every(run => run.bold));
  assert.ok(runs.filter(run => run.value === "E").every(run => run.underline));
});

it("preserves table order and leaves unknown and unsupported fields opaque", async () => {
  const opaque = ["UNKNOWN", "NUMCHARS extra", "NUMCHARS \\* ROMAN", "NUMCHARS".padEnd(257)];
  const output = await convert(`<w:p>${run("Before ")}${field("NUMCHARS", run("77"), false)}</w:p><w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p>${field("NUMCHARS", run("77"), true)}${run(" Cell")}</w:p></w:tc></w:tr></w:tbl><w:p>${opaque.map(instruction => field(instruction, run("77"), false) + field(instruction, run("77"), true)).join("")}${run(" After")}</w:p>`);
  assert.equal(decode(output).split("\\fldinst ").length - 1, 2);
  assert.equal(inspect(output).text.trim(), `Before 0\n0 Cell${"77".repeat(opaque.length * 2)} After`);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps file SDK output atomic and storage bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-numchars/complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst NUMCHARS")) {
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
    await writeFuseFile(backing, "/source.docx", input);
    await writeFuseFile(backing, "/source.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: 100}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "storage failure" ? mode : "outputBytes limit exceeded"), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
