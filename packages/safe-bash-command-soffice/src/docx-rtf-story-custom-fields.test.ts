import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-story-custom-fields/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
function inspect(rtf: string) {
  const output = encode(rtf), parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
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
function groups(rtf: string, control: string) {
  const result: string[] = [];
  let start = rtf.indexOf(`{\\${control}`);
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0, "RTF group must close");
    result.push(rtf.slice(start, end));
    start = rtf.indexOf(`{\\${control}`, end);
  }
  return result;
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// RTF locks matching/stale strings and typed caches alike, independently of ODT.
// Recorded fields remain in their original stories on actual WASM DOCX reread.
// MERGEFORMAT is normalized away; date metadata has day precision. No live oracle.
for (const reference of references) it(`retains locked story DOCPROPERTY in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-custom-fields/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const rtf = decode(await readFuseFile(fs, "/output/source.rtf"));
    const stories = groups(rtf, reference.story + " ");
    assert.equal(stories.length, 1);
    const story = stories[0]!;
    assert.ok(story.includes(`{\\*\\fldinst DOCPROPERTY "${reference.property}"}`), story);
    const fields = groups(story, "field");
    assert.deepEqual(fields.map(field => inspect(field).text), [reference.cache]);
    assert.ok(fields[0]!.startsWith("{\\field\\fldlock"));
    assert.equal(reference.field, '{\\field\\fldlock{\\*\\fldinst  DOCPROPERTY "' + reference.property + '"}{\\fldrslt ' + reference.cache + '}}');
    for (const run of inspect(fields[0]!).runs) {
      assert.ok(groups(rtf, "fonttbl")[0]!.includes(`{\\f${run.font}\\fnil Arial;}`));
      assert.equal(run.size, 12);
    }
    for (const property of [String.raw`{\propname Approved}\proptype11{\staticval 1}`, String.raw`{\propname Client Name}\proptype30{\staticval Ada Lovelace}`, String.raw`{\propname ContractCount}\proptype3{\staticval 42}`, String.raw`{\propname ReviewDate}\proptype64{\staticval 2024. 05. 17.}`, String.raw`{\propname UnitPrice}\proptype5{\staticval 12.5}`]) assert.ok(rtf.includes(property), rtf);
    assert.equal(groups(rtf, "field").length, 1, "field stays only in its story");
    assert.equal(inspect(story.replace(`\\${reference.story} `, "")).text, `Decision: ${reference.cache} End.` + "\n");
    assert.equal(inspect(rtf.replace(story, "")).text, "Body page one.\nBody page two.\n");
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
const textRun = (value: string, properties = "") => run(`<w:t xml:space="preserve">${escapeXml(value)}</w:t>`, properties);
function field(instruction: string, cache: string, complex: boolean, locked = false) {
  const lock = locked ? ' w:fldLock="true"' : "";
  const cached = textRun(cache.slice(0, 3), "<w:b/>") + textRun(cache.slice(3), "<w:b/>");
  return complex ? run(`<w:fldChar w:fldCharType="begin"${lock}/>`) + run(`<w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText>`) + run(`<w:instrText>${escapeXml(instruction.slice(8))}</w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>') + cached + run('<w:fldChar w:fldCharType="end"/>', "<w:i/>")
    : `<w:fldSimple w:instr="${escapeXml(instruction)}"${lock}>${cached}</w:fldSimple>`;
}
function source(kind: "header" | "footer", content: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${textRun("Body")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${tag} ${ns}><w:p>${content}</w:p></w:${tag}>`),
    "docProps/core.xml": encode('<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Built-in title</dc:title></cp:coreProperties>'),
    "docProps/custom.xml": encode(`<c:Properties xmlns:c="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:v="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">${["Client Name", "Title", 'R&D {Name} "quoted" Ω'].map(name => `<c:property name="${escapeXml(name)}"><v:lpwstr>${name === "Title" ? "Custom title" : "Ada Lovelace"}</v:lpwstr></c:property>`).join("")}</c:Properties>`)
  });
}
for (const kind of ["header", "footer"] as const) for (const complex of [false, true])
it(`keeps ${kind} custom identities, locks, boundaries and styles (${complex})`, async () => {
  const cache = " A  {old} \\ Ω 🚀 ";
  const input = source(kind, textRun("Before ", '<w:u w:val="single"/>')
    + field('DOCPROPERTY "R&D {Name} \\"quoted\\" Ω"', cache, complex)
    + field(' docproperty "Client Name" \\* mergeformat '.padEnd(256), "", complex)
    + field('DOCPROPERTY "Client Name"', "Ada Lovelace", complex)
    + field('DOCPROPERTY "Client Name"', "Old value", complex, true)
    + field('DOCPROPERTY "Title"', "Custom title", complex)
    + field('MERGEFIELD "Client Name"', "Merge cache", complex)
    + field('IF 1 < 2 "Yes" "No"', "Conditional cache", complex)
    + textRun(" After", '<w:u w:val="single"/>') + field("PAGE", "99", false));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), story = groups(rtf, kind + " ")[0]!;
  const fields = groups(story, "field");
  assert.equal(fields.length, 8);
  assert.ok(fields[0]!.includes(String.raw`{\*\fldinst DOCPROPERTY "R&D \{Name\} \\"quoted\\" \u937?"}`), fields[0]);
  for (const field of fields.slice(0, 5)) assert.ok(field.startsWith("{\\field\\fldlock"), field);
  for (const field of fields.slice(5)) assert.ok(!field.includes("\\fldlock"), field);
  assert.ok(fields[1]!.includes('{\\*\\fldinst DOCPROPERTY "Client Name"}'));
  assert.ok(fields[4]!.includes('{\\*\\fldinst DOCPROPERTY "Title"}'));
  assert.ok(fields[5]!.includes('{\\*\\fldinst MERGEFIELD "Client Name"}'));
  assert.ok(fields[6]!.includes('\\fldinst IF 1 < 2 "Yes" "No"'));
  assert.ok(fields[7]!.includes("\\fldinst PAGE"));
  assert.deepEqual(fields.map(field => inspect(field).text), [cache, "", "Ada Lovelace", "Old value", "Custom title", "Merge cache", "Conditional cache", "1"]);
  for (const field of fields.slice(0, 7)) for (const run of inspect(field).runs) {
    assert.equal(Boolean(run.bold), !complex);
    assert.equal(Boolean(run.italic), complex);
    assert.equal(run.underline, 0);
  }
  const storyText = inspect(story.replace(`\\${kind} `, ""));
  assert.equal(storyText.text, `Before ${cache}Ada LovelaceOld valueCustom titleMerge cacheConditional cache After1\n`);
  assert.equal(storyText.runs.filter(run => run.underline).map(run => run.value).join(""), "Before  After");
  assert.equal(inspect(rtf.replace(story, "")).text, "Body\n");
  assert.ok(!rtf.includes("\\fldinst TITLE"));
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF story custom export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-custom-fields/stale-footer-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst DOCPROPERTY ")) {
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

for (const complex of [false, true]) it(`rejects malformed and oversized story custom fields atomically (${complex})`, async () => {
  for (const instruction of ['DOCPROPERTY', 'DOCPROPERTY ""', 'DOCPROPERTY "Unclosed', 'DOCPROPERTY "Name"extra', 'DOCPROPERTY Name extra', 'DOCPROPERTY Missing', 'DOCPROPERTY "client name"', 'DOCPROPERTY "Client Name" \\* Upper', 'DOCPROPERTY "Client Name"'.padEnd(257)]) {
    const input = source("header", field(instruction, "Cache", complex)), saved = encode("previous RTF");
    const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
  }
});

it("bounds story custom caches before RTF publication", async () => {
  const input = source("footer", field('DOCPROPERTY "Client Name"', "cache ".repeat(10000), true)), saved = encode("previous RTF");
  const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.rtf"), saved);
});
