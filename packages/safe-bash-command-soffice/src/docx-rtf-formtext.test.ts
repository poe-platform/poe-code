import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-formtext/expected.json" with {type: "json"};
import fillinReferences from "./fixtures/docx-odt-fillin-field/expected.json" with {type: "json"};
import storyFillinReferences from "./fixtures/docx-odt-story-fillin/expected.json" with {type: "json"};

import checkboxReferences from "./fixtures/docx-rtf-checkbox/expected.json" with {type: "json"};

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

function fieldGroups(rtf: string, destination = "field") {
  const marker = ["field", "header", "footer"].includes(destination) ? `{\\${destination}` : `{\\*\\${destination}`;
  const fields: Uint8Array[] = [];
  let start = rtf.indexOf(marker);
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
    start = rtf.indexOf(marker, end);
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

for (const [name, answer] of [["docx-rtf-formtext/legacy-text", "Alex"], ["docx-odt-fillin-field/default-body-simple", "Grace Hopper"], ["docx-rtf-checkbox/legacy-checkbox-on", ""]])
it(`exposes the same form field through the command route: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${name}.docx`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/source.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(fieldGroups(decode(await readFuseFile(fs, "/output/source.rtf"))).map(group => inspect(group).text), [answer]);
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

it("keeps unsupported form instructions as cached text", async () => {
  const instructions = ['FORMCHECKBOX extra', 'FORMCHECKBOX'.padEnd(257), 'FORMDROPDOWN', 'FORMTEXT extra', 'FORMTEXT'.padEnd(257)];
  const output = await convert(instructions.map(instruction => field(instruction, run("Cache"))).join(""));
  assert.equal(fieldGroups(decode(output)).length, 0);
  assert.equal(inspect(output).text, "Cache".repeat(instructions.length) + "\n");
});

it("keeps the legacy form result in ODT without using a FILLIN element", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-rtf-formtext/legacy-text.docx", import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = decode(readZipArchiveEntries(files.get("/source.odt")!).get("content.xml"));
  assert.ok(content.includes("Alex"));
  assert.ok(content.includes("<field:fieldmark-start"));
  assert.ok(!content.includes("text:form-text"));
  assert.ok(!content.includes("text:text-input"));
});

for (const inputName of ["docx-rtf-formtext/legacy-text", "docx-odt-fillin-field/default-body-complex", "docx-odt-story-fillin/default-footer-complex", "docx-rtf-checkbox/legacy-checkbox-off"])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF form export atomic and releases scratch storage (${inputName}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${inputName}.docx`, import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  const baseline = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(baseline.exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes(inputName.includes("checkbox") ? "FORMCHECKBOX" : "FORMTEXT")) {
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
    if (mode === "output limit") {
      const exact = await runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, signal: controller.signal,
        limits: {maxOutputBytes: outputLimit + 1 + encode(baseline.stdout).length}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(exact.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(backing, "/source.rtf"), files.get("/source.rtf"));
    }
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

// Actual Matbee 2.7.2 body RTF uses DoFormText, unlike legacy DOCX FORMTEXT.
// The original inputs also serve the ODT/PDF regressions. Recorded RTF-to-DOCX
// restores FORMTEXT + ffData/name + textInput. Changing only ffname to Client
// contact restores that name and keeps Grace Hopper. Explanatory source:
// LibreOffice/core d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1,
// sw/source/filter/ww8/rtfexport.cxx:404-439. No live oracle in these tests.
const recordedInputInstruction = "{\\*\\fldinst{ FORMTEXT }{\\*\\formfield {\\fftype0\\fftypetxt0{\\*\\ffname Customer name}{\\*\\ffdeftext Grace Hopper}}}}";
for (const reference of fillinReferences) it(`maps body FILLIN to editable FORMTEXT: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-fillin-field/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.rtf")!, rtf = decode(output);
  assert.equal(fieldGroups(rtf).length, 1);
  assert.equal(decode(fieldGroups(rtf, "fldinst")[0]), recordedInputInstruction);
  assert.equal(inspect(fieldGroups(rtf)[0]!).text, reference.cache);
  assert.equal(inspect(output).text, reference.pages.join("\n") + "\n");
  assert.ok(inspect(fieldGroups(rtf)[0]!).runs.every(run => run.size === 12));
  assert.ok(rtf.includes("\\fnil Arial;"));
  // This is the exact prompt-only edit accepted by the recorded WASM DOCX
  // importer as ffData/name=Client contact with a FORMTEXT/textInput field.
  const edited = rtf.replace("\\ffname Customer name", "\\ffname Client contact");
  assert.equal(decode(fieldGroups(edited, "fldinst")[0]), recordedInputInstruction.replace("Customer name", "Client contact"));
  assert.deepEqual(inputMetadata(edited, "ffdeftext"), [reference.cache]);
  assert.deepEqual(fieldGroups(edited).map(group => inspect(group).text), [reference.cache]);
  assert.ok(!rtf.includes("FILLIN") && !rtf.includes("Ada Lovelace"));
  assert.deepEqual(files.get("/source.docx"), input);
});

function inputMetadata(rtf: string, name: string) {
  return fieldGroups(rtf, name).map(group => inspect(encode(decode(group).replace(`{\\*\\${name} `, "{"))).text);
}

// The same recorded reference maps header/footer FILLIN to FORMTEXT in its
// original story. Actual RTF-to-DOCX rereads restore ffData/name and textInput;
// actual PDF rereads display the current answer on both pages. First/default
// stories may duplicate fields, so check each story rather than a global count.
for (const reference of storyFillinReferences) it(`maps story FILLIN to editable FORMTEXT: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-fillin/${reference.name}.docx`, import.meta.url)));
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
    assert.equal(diagnostic, "");
    const output = await readFuseFile(fs, "/output/source.rtf"), rtf = decode(output);
    const stories = fieldGroups(rtf, reference.story);
    assert.ok(stories.length > 0);
    for (const bytes of stories) {
      const story = decode(bytes), fields = fieldGroups(story);
      assert.equal(fields.length, 1);
      assert.equal(decode(fieldGroups(story, "fldinst")[0]), recordedInputInstruction);
      assert.equal(inspect(fields[0]!).text, reference.cache);
      const visible = inspect(encode(story.replace(`{\\${reference.story} `, "{")));
      assert.equal(visible.text.trimEnd(), reference.storyText);
      assert.ok(visible.runs.filter(run => run.value.trim()).every(run => run.size === 12));
      const edited = story.replace("\\ffname Customer name", "\\ffname Client contact");
      assert.deepEqual(inputMetadata(edited, "ffname"), ["Client contact"]);
      assert.deepEqual(inputMetadata(edited, "ffdeftext"), [reference.cache]);
      assert.deepEqual(fieldGroups(edited).map(group => inspect(group).text), [reference.cache]);
    }
    let body = rtf;
    for (const story of stories) body = body.replace(decode(story), "");
    assert.equal(inspect(encode(body)).text, "Body page one.\nBody page two.\n");
    assert.ok(rtf.includes("\\fnil Arial;"));
    assert.ok(!rtf.includes("FILLIN") && !rtf.includes("Ada Lovelace"));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

for (const complex of [false, true]) it(`keeps adjacent, empty and escaped story FILLIN fields and closure style (${complex})`, async () => {
  const instruction = 'FILLIN "R&D {Client} 🚀 \\ name" \\d "Ada Lovelace"';
  const answer = " A  & <B> {C} \\ Ω 🚀 ";
  const cache = run(answer.slice(0, 3), "<w:b/>") + run(answer.slice(3), "<w:b/>");
  const storyField = complex ? field(instruction, cache).replace('<w:r><w:fldChar w:fldCharType="end"/>', '<w:r><w:rPr><w:i/></w:rPr><w:fldChar w:fldCharType="end"/>')
    : `<w:fldSimple w:instr="${escapeXml(instruction)}">${cache}</w:fldSimple>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const input = createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${run("Before ")}${storyField}${storyField}<w:fldSimple w:instr="FILLIN &quot;&quot;"/><w:fldSimple w:instr="FILLIN &quot;Empty answer&quot;"/>${run(" After")}<w:fldSimple w:instr="PAGE">${run("99")}</w:fldSimple></w:p></w:hdr>`)
  });
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const story = decode(fieldGroups(decode(files.get("/source.rtf")), "header")[0]);
  assert.deepEqual(inputMetadata(story, "ffname"), ["R&D {Client} 🚀 \\ name", "R&D {Client} 🚀 \\ name", "Empty answer"]);
  assert.deepEqual(inputMetadata(story, "ffdeftext"), [answer, answer, "", ""]);
  const fields = fieldGroups(story);
  assert.deepEqual(fields.map(group => inspect(group).text), [answer, answer, "", "", "1"]);
  for (const group of fields.slice(0, 2)) {
    assert.ok(inspect(group).runs.every(run => !!run.bold === !complex && !!run.italic === complex));
  }
  assert.equal(inspect(encode(story.replace("{\\header ", "{"))).text.trimEnd(), `Before ${answer}${answer} After1`);
  assert.ok(!story.includes("Ada Lovelace"));
});
it("keeps FILLIN prompts and current answers separate, escaped and chunk bounded", async () => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const output = await convert(run("Before ") + field('FILLIN "R&D {Customer} 🚀 \\ name"', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"))
    + field('FILLIN "Client contact" \\d "Ada Lovelace"', run("Grace Hopper")) + field("FORMTEXT", run("Legacy")) + run(" After"));
  const rtf = decode(output);
  assert.deepEqual(inputMetadata(rtf, "ffname"), ["R&D {Customer} 🚀 \\ name", "Client contact"]);
  assert.deepEqual(inputMetadata(rtf, "ffdeftext"), [cache, "Grace Hopper"]);
  assert.deepEqual(fieldGroups(rtf).map(group => inspect(group).text), [cache, "Grace Hopper", "Legacy"]);
  const {runs, text} = inspect(output);
  assert.equal(text, `Before ${cache}Grace HopperLegacy After\n`);
  assert.equal(runs.filter(run => run.bold).map(run => run.value).join(""), cache.slice(0, 100));
  assert.equal(runs.filter(run => run.italic).map(run => run.value).join(""), cache.slice(100));
});

it("retains empty FILLIN answers and prompts, including an entirely empty paragraph", async () => {
  for (const body of [field('FILLIN "Client contact"', ""), '<w:fldSimple w:instr="FILLIN &quot;Client contact&quot;"><w:r><w:t/></w:r></w:fldSimple>', '<w:fldSimple w:instr="FILLIN &quot;Client contact&quot;"/>']) {
    const rtf = decode(await convert(body));
    assert.deepEqual(inputMetadata(rtf, "ffname"), ["Client contact"], body + rtf);
    assert.deepEqual(inputMetadata(rtf, "ffdeftext"), [""]);
    assert.deepEqual(fieldGroups(rtf).map(group => inspect(group).text), [""]);
  }
  const rtf = decode(await convert(field('FILLIN ""', run("Current"))));
  assert.deepEqual(inputMetadata(rtf, "ffname"), []);
  assert.deepEqual(inputMetadata(rtf, "ffdeftext"), ["Current"]);
});

// Recorded @matbee/libreoffice-converter 2.7.2 (wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0).
// All three legacy states reread as an unchecked Bookmark checkbox; enhanced
// name/default/help metadata is not implemented by RtfExport::WriteFormData.
// Modern controls remain static glyphs. The reference never runs in CI.
function* xmlElements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* xmlElements(child);
}
for (const reference of checkboxReferences) it(`retains recorded RTF checkbox structure: ${reference.name}`, async () => {
  const fixture = (suffix: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-checkbox/${reference.name}${suffix}`, import.meta.url)));
  const input = fixture(".docx"), recordedRtf = fixture(".rtf"), reread = fixture("-reread.docx");
  for (const [bytes, hash] of [[input, reference.inputSHA256], [recordedRtf, reference.rtfSHA256], [reread, reference.rereadSHA256]] as const)
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(createHash("sha256").update(files.get("/source.docx")!).digest("hex"), reference.inputSHA256);
  const output = files.get("/source.rtf")!, groups = fieldGroups(decode(output));
  assert.equal(groups.length, reference.fields);
  assert.deepEqual(groups.map(decode), Array<string>(reference.fields).fill("{\\field{\\*\\fldinst FORMCHECKBOX}{\\fldrslt }}"));
  assert.equal(inspect(output).text.split("\n").join(""), reference.text);
  assert.deepEqual(files.get("/source.docx"), input);
  // Independently recorded RTF export and DOCX reread establish field type,
  // result, and reference state limits, beyond raw token counts or visible text.
  const recordedGroups = fieldGroups(decode(recordedRtf));
  assert.equal(recordedGroups.length, reference.fields);
  for (const group of recordedGroups) {
    assert.ok(decode(group).includes("{ FORMCHECKBOX }"));
    assert.equal(inspect(group).text, "");
  }
  const nodes = [...xmlElements(parseXml(decode(readZipArchiveEntries(reread).get("word/document.xml")), {retainContent: true}))];
  assert.equal(nodes.filter(node => node.localName === "checkBox").length, reference.fields);
  assert.equal(nodes.filter(node => node.localName === "ffData").length, reference.fields);
  assert.deepEqual(nodes.filter(node => node.localName === "instrText").map(node => node.content.map(part => part.kind === "text" ? part.text : "").join("").trim()), Array<string>(reference.fields).fill("FORMCHECKBOX"));
  for (const data of nodes.filter(node => node.localName === "ffData")) {
    assert.equal(data.children.find(node => node.localName === "name")?.attributes.find(attribute => attribute.localName === "val")?.value, "Bookmark");
    assert.ok(![...xmlElements(data)].some(node => node.localName === "checked" || node.localName === "default"));
  }
  assert.equal(nodes.filter(node => node.localName === "t").map(node => node.content.map(part => part.kind === "text" ? part.text : "").join("")).join(""), reference.text);
});

it("keeps split, adjacent and empty checkbox anchors without leaking cached glyphs", async () => {
  const checkbox = field(" formcheckbox ".padEnd(256), run("stale glyph"));
  const output = await convert(checkbox + run("Before ") + checkbox + field("FORMTEXT", run("Current")) + checkbox + run(" After") + checkbox);
  assert.deepEqual(fieldGroups(decode(output)).map(group => inspect(group).text), ["", "", "Current", "", ""]);
  assert.equal(inspect(output).text, "Before Current After\n");
  const empty = await convert(field("FORMCHECKBOX", ""));
  assert.equal(fieldGroups(decode(empty)).length, 1);
  assert.equal(inspect(empty).text, "\n");
});
