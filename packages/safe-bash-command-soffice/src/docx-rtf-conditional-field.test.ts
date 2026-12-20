import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-odt-conditional-field/expected.json" with {type: "json"};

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

// Recorded LibreOffice WASM 24.8.8 / converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: RTF retains IF 1 < 2 (or 2 < 1),
// both quoted branches and Old result. Its DOCX reread keeps the instruction;
// PDF rereads select Approved/Rejected branch and flip when only operands change.
for (const reference of references) it(`retains body IF in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-conditional-field/${reference.name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output);
    const condition = reference.attributes.condition.slice("ooow:".length);
    assert.ok(rtf.includes(`{\\*\\fldinst IF ${condition} "Approved branch" "Rejected branch"}`), rtf);
    assert.equal(rtf.split("\\fldinst IF ").length - 1, 1);
    assert.ok(inspect(output).text.includes("Decision: Old result End."));
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escapeXml(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escapeXml(instruction)}">${cache}</w:fldSimple>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/source.rtf")!;
}
for (const complex of [false, true]) it(`keeps one RTF field across styled cache chunks and adjacent fields (${complex})`, async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field('IF "1" < "2" "Approved branch" "Rejected branch"', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('IF 2 < 1 "Approved branch" "Rejected branch"', run("Other"), complex) + run(" After")
    + field("PAGE", run("99"), false) + field("UNKNOWN", run("opaque"), false));
  const rtf = decode(output), {runs, text} = inspect(output);
  assert.equal(rtf.split("\\fldinst IF ").length - 1, 2);
  assert.ok(rtf.includes('{\\*\\fldinst IF 1 < 2 "Approved branch" "Rejected branch"}'));
  assert.ok(rtf.includes('{\\*\\fldinst IF 2 < 1 "Approved branch" "Rejected branch"}'));
  assert.ok(rtf.includes("{\\*\\fldinst PAGE}"));
  assert.equal(text, `Before ${cache}Other After1opaque\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
  assert.ok(!rtf.includes("\\fldinst UNKNOWN"));
});

it("escapes RTF syntax and field operand quotes independently", async () => {
  const output = await convert(field('IF 1 < 2 "A {yes} \\"quoted\\" Ω" "C:\\path no"', run("Old {result} \\ Ω"), false));
  assert.ok(decode(output).includes(String.raw`{\*\fldinst IF 1 < 2 "A \{yes\} \\"quoted\\" \u937?" "C:\\path no"}`), decode(output));
  assert.equal(inspect(output).text, "Old {result} \\ Ω\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF conditional export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-conditional-field/less-true-body-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst IF ")) {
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
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    if (mode !== "output limit") assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
