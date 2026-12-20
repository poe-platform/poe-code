import assert from "node:assert/strict";
import {createHash} from "node:crypto";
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

// Recorded Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0: four RTF exports and eight actual PDF reopenings
// isolate ASK omission from two literal controls. Both surrounding spaces and
// page two survive; no live reference runtime or mixed REF-loss expectation.
// Literal fixtures compress the ZIP envelope; recorded document parts are unchanged.
const references = [
  {
    "name": "hidden-body-simple",
    "folder": "docx-odt-ask-field",
    "sha256": "2d1fd2a91f6a8c2ceaf1f49536f1b319bcfd497ed0e742cbf297c09e50b1e6a2",
    "text": "Field 1:  End.\nBody page two.\n"
  },
  {
    "name": "literal-simple",
    "folder": "docx-rtf-ask-field",
    "sha256": "80a308279408a388fcfa39185ef1b536b6c6d5a77e97e0d173a2dda8fcea4812",
    "text": "Field 1: Grace Hopper End.\nBody page two.\n"
  },
  {
    "name": "hidden-body-complex",
    "folder": "docx-odt-ask-field",
    "sha256": "cd6c020edbb9baeb630b1e21b07253f2fd2be3bb0dbce62f291eef51701da9b1",
    "text": "Field 1:  End.\nBody page two.\n"
  },
  {
    "name": "literal-complex",
    "folder": "docx-rtf-ask-field",
    "sha256": "d2fde82b36799303bbf5723336687ed116301872f18afbe7966c3cb8642b2449",
    "text": "Field 1: Grace Hopper End.\nBody page two.\n"
  }
];
for (const reference of references) it(`omits only hidden body ASK answers in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${reference.folder}/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output);
    assert.equal(inspect(output).text, reference.text);
    assert.ok(!rtf.includes("\\fldinst"));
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
  assert.deepEqual(files.get("/source.docx"), input);
  return files.get("/source.rtf")!;
}
for (const complex of [false, true]) it(`preserves visible caches, styles and boundaries around hidden ASK in RTF (${complex})`, async () => {
  const output = await convert(run("Before ", "<w:b/>")
    + field('ASK Customer "Prompt"', run("Grace ") + field("REF Unknown", run("Hopper"), complex), complex)
    + run(" After", "<w:i/>") + field("REF Customer", run("Old customer"), complex)
    + field('ASK Customer "Next"', run("Katherine Johnson"), complex)
    + field('ASK Customer "Empty" \\d "Ada Lovelace"', "", complex)
    + field('SET Customer "New"', run("Hidden SET"), complex)
    + field('FILLIN "Unnamed"', run("Visible answer"), complex)
    + field("REF Customer", run("Still cached"), complex)
    + ["ASK", 'ASK "" "Prompt"', 'ASK Customer "' + "x".repeat(257) + '"']
      .map(instruction => field(instruction, run("|Opaque"), complex)).join("")
    + field('ASK "Customer" "Quoted prompt"', run("Grace Hopper"), complex) + run(" End"));
  const {text, runs} = inspect(output);
  assert.equal(text, "Before  AfterOld customerVisible answerStill cached|Opaque|Opaque|Opaque End\n");
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), "Before ");
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), " After");
  assert.ok(!decode(output).includes("\\fldinst ASK"));
});

for (const complex of [false, true]) it(`omits large ASK RTF answers with bounded storage (${complex})`, async t => {
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536, `unbounded read: ${size}`);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const output = await convert(run("Before ") + field('ASK Customer "Prompt"', run("é🙂".repeat(12000)), complex) + run(" After"));
  assert.equal(inspect(output).text, "Before  After\n");
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps ASK RTF export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-ask-field/hidden-body-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).startsWith("{\\rtf1")) {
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
