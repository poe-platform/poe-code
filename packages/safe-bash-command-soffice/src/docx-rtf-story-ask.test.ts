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
function inspect(bytes: Uint8Array) {
  const parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: (Extract<RtfTextStep, {kind: "text"}> & {story: string})[] = [];
  let story = "body", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "header" || event.kind === "footer") story = event.active ? event.kind : "body";
    else if (event.kind === "text") runs.push({...event, story});
    step = parser.next(value);
  }
  return runs;
}

// Recorded Matbee 2.7.2 WASM, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0,
// LibreOfficeDev 24.8.8.0.0: four RTF exports and six actual PDF reopenings.
// ASK is invisible in both stories on both pages; literal Grace Hopper survives.
// Existing ASK fixtures are exact; literal fixtures only compress the ZIP envelope.
const references = [
  {name: "hidden-header-simple", folder: "docx-odt-story-ask", story: "header", text: "Field 1:  End.\n", sha256: "0cdd9a57b0c440dd63f1926240af947e0e966d0ec00f60199e343ceda59c53f8"},
  {name: "hidden-footer-complex", folder: "docx-odt-story-ask", story: "footer", text: "Field 1:  End.\n", sha256: "33653b49c16d18f56a5af52156442d07ce100b7795bae8bd0785214f1d778a11"},
  {name: "literal-simple", folder: "docx-rtf-story-ask", story: "header", text: "Field 1: Grace Hopper End.\n", sha256: "fab72962b2619e07479f18a6de3b4fd7f31c9d0cfe89413a0bf2f178b3d71a1b"},
  {name: "literal-complex", folder: "docx-rtf-story-ask", story: "footer", text: "Field 1: Grace Hopper End.\n", sha256: "223dcfe593e30a3d143c6902cd755a50601a55a24c946ddab48dee5b73badad8"}
];
for (const reference of references) it(`omits only isolated hidden story ASK in RTF: ${reference.name}`, async () => {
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
    const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output), runs = inspect(output);
    assert.equal(runs.filter(run => run.story === reference.story).map(run => run.value).join(""), reference.text);
    assert.equal(runs.filter(run => run.story === "body").map(run => run.value).join(""), "Body page one.\nBody page two.\n");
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
function source(content: string, kind = "header") {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const root = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="parity-${kind}.xml"/></Relationships>`),
    [`word/parity-${kind}.xml`]: encode(`<w:${root} ${ns}><w:p>${content}</w:p></w:${root}>`)
  });
}
for (const complex of [false, true]) it(`preserves ordinary story styles and visible inputs around hidden ASK (${complex})`, async () => {
  const kind = complex ? "footer" : "header";
  const input = source(run("Before ", "<w:b/>")
    + field('ASK Customer "Prompt" \\d "Ada Lovelace"', run("Grace ", "<w:i/>") + run("Hopper", "<w:b/>"), complex)
    + run(" After", "<w:i/>") + field('ASK "Customer" "Empty"', "", complex)
    + field('SET Customer "New"', run("Hidden SET"), complex)
    + field('FILLIN "Unnamed"', run("Visible answer"), complex) + run(" End"), kind);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const runs = inspect(files.get("/source.rtf")!).filter(run => run.story === kind);
  assert.equal(runs.map(run => run.value).join(""), "Before  AfterVisible answer End\n");
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), "Before ");
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), " After");
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const complex of [false, true]) it(`keeps story ASK bounds and rejects unsupported mixed REF without losing caches (${complex})`, async () => {
  for (const content of [
    field('ASK Customer "Prompt"', run("Wide ".repeat(15000)), complex),
    ...['ASK', 'ASK "" "Prompt"', 'ASK Customer "' + "x".repeat(257) + '"']
      .map(instruction => field(instruction, run("Answer"), complex)),
    field('ASK Customer "Prompt"', run("Grace Hopper"), complex) + field("REF Customer \\x", run("Old customer"), complex)
  ]) {
    const input = source(content), saved = encode("previous RTF"), files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(content.includes("Wide ") ? "header/footer does not fit" : "header/footer field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story ASK RTF atomic and releases bounded scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = source(field('ASK Customer "Customer name"', run("Grace ") + run("Hopper"), true));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const read = PagedStorage.prototype.read, write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, size: number) {
    assert.ok(size <= 65536);
    return read.call(this, position, size);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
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
