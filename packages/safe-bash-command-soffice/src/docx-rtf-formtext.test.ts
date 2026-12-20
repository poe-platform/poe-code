import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-formtext/expected.json" with {type: "json"};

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

function fieldGroups(rtf: string) {
  const fields: Uint8Array[] = [];
  let start = rtf.indexOf("{\\field");
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0, "field group must close");
    fields.push(encode(rtf.slice(start, end)));
    start = rtf.indexOf("{\\field", end);
  }
  return fields;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Independent WASM RTF-to-DOCX
// rereads restore one FORMTEXT / ffData/textInput, with current Alex or empty.
// Editing only the restored result to Ada renders Before Ada After.
// The reference loses Recipient, Default, help/status and textInput properties.
// Literal and modern plain/rich controls reread without fields. No live oracle.
// Explanatory source: LibreOffice/core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// sw/source/filter/ww8/{rtfexport,rtfattributeoutput}.cxx: WriteFormData/WriteField_Impl.
for (const reference of references) it(`retains only legacy FORMTEXT in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-formtext/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.rtf")!, rtf = decode(output), groups = fieldGroups(rtf);
  assert.equal(groups.length, reference.fields.length);
  assert.deepEqual(groups.map(group => inspect(group).text), reference.instructions.map(() => reference.result));
  for (const group of groups) assert.ok(decode(group).includes("\\fldinst FORMTEXT}"), decode(group));
  assert.equal(inspect(output).text.split("\n").join(""), reference.text);
  for (const metadata of ["Recipient", "Default", "ffname", "ffdeftext", "ffhelptext", "ffstattext"]) assert.ok(!rtf.includes(metadata), metadata);
  assert.deepEqual(files.get("/source.docx"), input);
});

it("exposes the same form field through the command route", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-rtf-formtext/legacy-text.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(fieldGroups(decode(await readFuseFile(fs, "/output/source.rtf"))).map(group => inspect(group).text), ["Alex"]);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
function field(instruction: string, cache: string) {
  return `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escapeXml(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`;
}
async function convert(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  return files.get("/source.rtf")!;
}
it("keeps split, adjacent and empty form results, including paragraph-end anchors", async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(field("FORMTEXT", "") + run("Before ")
    + field("FORMTEXT", run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"))
    + field("FORMTEXT", "") + field("FORMTEXT", run("Other"))
    + run(" After") + field("FORMTEXT", ""));
  assert.deepEqual(fieldGroups(decode(output)).map(group => inspect(group).text), ["", cache, "", "Other", ""]);
  const {runs, text} = inspect(output);
  assert.equal(text, `Before ${cache}Other After\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
});

it("recognizes a split instruction up to the retained instruction bound", async () => {
  const output = await convert(field(" formtext ".padEnd(256), run("Current")));
  assert.deepEqual(fieldGroups(decode(output)).map(group => inspect(group).text), ["Current"]);
});

it("preserves an entirely empty form paragraph", async () => {
  assert.deepEqual(fieldGroups(decode(await convert(field("FORMTEXT", "")))).map(group => inspect(group).text), [""]);
});

it("keeps FILLIN and unsupported form instructions as cached text", async () => {
  const instructions = ['FILLIN "Prompt"', 'FORMCHECKBOX', 'FORMDROPDOWN', 'FORMTEXT extra', 'FORMTEXT'.padEnd(257)];
  const output = await convert(instructions.map(instruction => field(instruction, run("Cache"))).join(""));
  assert.equal(fieldGroups(decode(output)).length, 0);
  assert.equal(inspect(output).text, "Cache".repeat(instructions.length) + "\n");
});

it("keeps legacy form caches as ordinary text in ODT", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-rtf-formtext/legacy-text.docx", import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"));
  assert.ok(content.includes("Alex"));
  assert.ok(!content.includes("text:form-text"));
  assert.ok(!content.includes("text:text-input"));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF form export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-rtf-formtext/legacy-text.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst FORMTEXT")) {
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
      ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === failure);
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});
