import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {tokenizeRtf} from "safe-bash-command-unrtf";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-styleref/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-styleref/${name}.docx`, import.meta.url)));
async function inspect(bytes: Uint8Array) {
  const styles = new Map<number, string>(), fields: {instruction: string; result: string}[] = [];
  const paragraphs: {style: number; text: string}[] = [];
  let state = {destination: "body", style: 0, field: -1, bold: false, color: 0}, paragraph = "";
  const characters: {text: string; bold: boolean; color: number; field: number}[] = [];
  const stack: typeof state[] = [];
  for await (const token of tokenizeRtf(toByteSource(bytes), {signal: new AbortController().signal})) {
    if (token.kind === "open") stack.push({...state});
    else if (token.kind === "close") state = stack.pop()!;
    else if (token.kind === "control") {
      if (["fonttbl", "colortbl", "stylesheet", "fldinst", "fldrslt"].includes(token.name)) state.destination = token.name;
      else if (token.name === "field") {state.field = fields.length; fields.push({instruction: "", result: ""});}
      else if (token.name === "plain") {state.bold = false; state.color = 0;}
      else if (token.name === "b") state.bold = token.parameter !== 0;
      else if (token.name === "cf") state.color = token.parameter!;
      else if (token.name === "s") state.style = token.parameter!;
      else if (token.name === "par") {paragraphs.push({style: state.style, text: paragraph}); paragraph = "";}
    } else if (token.kind === "byte" && token.byte >= 32) {
      const text = String.fromCharCode(token.byte);
      if (state.destination === "body" || state.destination === "fldrslt") characters.push({text, bold: state.bold, color: state.color, field: state.field});
      if (state.destination === "stylesheet") styles.set(state.style, (styles.get(state.style) ?? "") + text);
      else if (state.destination === "fldinst") fields[state.field]!.instruction += text;
      else if (state.destination === "fldrslt") {fields[state.field]!.result += text; paragraph += text;}
      else if (state.destination === "body") paragraph += text;
    }
  }
  return {styles, fields, paragraphs, characters};
}
async function convert(input: Uint8Array) {
  const files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), input);
  return files.get("/input.rtf")!;
}

// Recorded direct @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// RTF keeps STYLEREF "heading 1" / "Section Title" and the same results as ODT.
// Independent WASM rereads update only the first result to Revised when the
// first heading is edited, with the instruction and cached field untouched.
for (const reference of references) it(`exports live body STYLEREF and its named style (${reference.name})`, async () => {
  const input = fixture(reference.name), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {assert.fail(decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, "/output/input.rtf"), {fields, styles, paragraphs} = await inspect(output);
    assert.deepEqual(fields, reference.results.map(result => ({instruction: `STYLEREF "${reference.style}"`, result})));
    assert.ok(!decode(output).includes("\\fldlock"));
    for (const paragraph of paragraphs.filter(p => p.text === "Overview" || p.text === "Details"))
      assert.equal(styles.get(paragraph.style), reference.style + ";");
    for (const paragraph of paragraphs.filter(p => p.text === "Distractor heading"))
      assert.notEqual(styles.get(paragraph.style), reference.style + ";");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string) => `<w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t>${escape(value)}</w:t></w:r>`;
function field(style: string, cache: string, complex = false) {
  const instruction = escape(`STYLEREF "${style.replaceAll('"', '\\"')}"`);
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${instruction}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${instruction}">${cache}</w:fldSimple>`;
}
function docx(body: string, name = "Section Title") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:styleId="Section"><w:name w:val="${escape(name)}"/></w:style></w:styles>`)
  });
}
for (const complex of [false, true]) it(`resolves forward references and empty caches through the SDK (${complex})`, async () => {
  const input = docx(`<w:p>${field("Section Title", "", complex)}${run(" / ")}${field("Section Title", run("Old chapter"), complex)}</w:p>` +
    `<w:p><w:pPr><w:pStyle w:val="Section"/></w:pPr>${run("Overview")}</w:p>`);
  const output = await convert(input), {fields, paragraphs, styles} = await inspect(output);
  assert.deepEqual(fields.map(f => f.result), ["Overview", "Overview"]);
  assert.deepEqual(fields.map(f => f.instruction), ['STYLEREF "Section Title"', 'STYLEREF "Section Title"']);
  assert.equal(styles.get(paragraphs[1]!.style), "Section Title;");
});
it("escapes RTF syntax in quoted style names and streams large referenced text", async () => {
  const name = 'R&D {Section} Ω', text = "A".repeat(20000) + "Ω";
  const input = docx(`<w:p><w:pPr><w:pStyle w:val="Section"/></w:pPr>${run(text)}</w:p><w:p>${field(name, run("Old chapter"))}</w:p>`, name);
  const rtf = decode(await convert(input));
  assert.ok(rtf.includes(String.raw`\fldinst STYLEREF "R&D \{Section\} \u937?"`));
  assert.equal(rtf.split(text.slice(0, 1000)).length - 1, 40);
  assert.ok(!rtf.includes("Old chapter"));
});

it("keeps field formatting scoped and preserves other fields and unsupported instructions", async () => {
  const input = docx(`<w:p><w:pPr><w:pStyle w:val="Section"/></w:pPr>${run("Overview")}</w:p><w:p>` +
    field("Section Title", run("Old chapter")) + `<w:r><w:t>After</w:t></w:r>` +
    `<w:fldSimple w:instr="PAGE">${run("1")}</w:fldSimple>` +
    `<w:fldSimple w:instr="STYLEREF 1">${run("numeric cache")}</w:fldSimple>` +
    `<w:fldSimple w:instr="STYLEREF &quot;Section Title&quot; \\n">${run("switched cache")}</w:fldSimple></w:p>`);
  const {fields, characters} = await inspect(await convert(input));
  assert.deepEqual(fields.map(f => f.instruction), ['STYLEREF "Section Title"', "PAGE"]);
  const result = characters.filter(c => c.field === 0);
  assert.equal(result.map(c => c.text).join(""), "Overview");
  assert.ok(result.every(c => c.bold && c.color > 0));
  const plain = characters.filter(c => !c.bold && c.color === 0);
  assert.equal(plain.map(c => c.text).join(""), "After");
  const text = characters.map(c => c.text).join("");
  assert.ok(text.includes("numeric cache") && text.includes("switched cache"));
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps STYLEREF RTF output atomic and storage bounded (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("body-complex-two-headings"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputLimit = (await convert(input)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst STYLEREF")) {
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
