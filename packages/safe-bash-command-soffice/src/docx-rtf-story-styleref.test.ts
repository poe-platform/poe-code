import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-odt-story-styleref/expected.json" with {type: "json"};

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
// Recorded RTF keeps an unlocked STYLEREF instruction and named paragraph
// styles. Reference PDF rereads resolve Overview on page 1 and Details on page 2;
// changing only Overview to Revised updates the first-page story. The last-page
// cached result is not the live page-resolution oracle.
for (const reference of references) it(`retains editable story STYLEREF in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-styleref/${reference.name}.docx`, import.meta.url)));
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
    assert.ok(story.includes(`{\\*\\fldinst STYLEREF "${reference.fields[0]!.name}"}`), story);
    assert.deepEqual(groups(story, "field").map(field => inspect(field).text), ["Old chapter"]);
    assert.equal(groups(rtf, "field").length, 1, "field stays only in its story");
    assert.equal(inspect(story.replace(`\\${reference.story} `, "")).text, "Chapter: Old chapter\n");
    const definitions = groups(groups(rtf, "stylesheet")[0]!.slice("{\\stylesheet".length), "s");
    const named = definitions.filter(style => style.endsWith(` ${reference.fields[0]!.name};}`));
    assert.equal(named.length, 1, "retains one named target style");
    const id = named[0]!.slice(3).split("\\")[0]!;
    const paragraphs = groups(rtf.replace(story, ""), "pard");
    const selected = paragraphs.filter(paragraph => paragraph.includes(`\\s${id}\\`)).map(paragraph => inspect(paragraph).text);
    assert.deepEqual(selected, reference.name.includes("carry") ? ["Overview\n"] : ["Overview\n", "Details\n"]);
    assert.equal(story.includes("\\fldlock"), false);
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
it("keeps named targets editable with escaped names and distinct paragraph formatting", async () => {
  const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-styleref/custom-header-simple.docx", import.meta.url))));
  for (const [name, bytes] of entries) if (name.endsWith(".xml"))
    entries.set(name, encode(decode(bytes).replaceAll("Section Title", "Section {Title}; Ω")));
  const body = decode(entries.get("word/document.xml"));
  entries.set("word/document.xml", encode(body.replace("Overview", "Revised").replace('<w:sz w:val="24" />', '<w:sz w:val="32" />')));
  const input = createStoredZipArchive(Object.fromEntries(entries)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), story = groups(rtf, "header ")[0]!;
  assert.ok(story.includes(String.raw`\fldinst STYLEREF "Section \{Title\}; \u937?"`));
  const named = groups(groups(rtf, "stylesheet")[0]!.slice("{\\stylesheet".length), "s")
    .find(style => style.endsWith(String.raw` Section \{Title\}\u59? \u937?;}`))!;
  assert.ok(named, "escapes the target style without terminating its definition");
  const id = named.slice(3).split("\\")[0]!;
  const selected = groups(rtf.replace(story, ""), "pard").filter(paragraph => paragraph.includes(`\\s${id}\\`));
  assert.deepEqual(selected.map(paragraph => inspect(paragraph).text), ["Revised\n", "Details\n"]);
  assert.equal(inspect(selected[0]!).runs.find(run => run.value === "R")?.size, 16);
  assert.equal(inspect(selected[1]!).runs.find(run => run.value === "D")?.size, 12);
  assert.deepEqual(files.get("/source.docx"), input);
});

const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
const textRun = (value: string, properties = "") => run(`<w:t xml:space="preserve">${escapeXml(value)}</w:t>`, properties);
function field(instruction: string, cache: string, complex: boolean) {
  const cached = textRun(cache.slice(0, 3), "<w:b/>") + textRun(cache.slice(3), "<w:b/>");
  return complex ? run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText>`) + run(`<w:instrText>${escapeXml(instruction.slice(8))}</w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>') + cached + run('<w:fldChar w:fldCharType="end"/>', "<w:i/>")
    : `<w:fldSimple w:instr="${escapeXml(instruction)}">${cached}</w:fldSimple>`;
}
function source(kind: "header" | "footer", content: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const tag = kind === "header" ? "hdr" : "ftr";
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${textRun("Body")}</w:p><w:sectPr><w:${kind}Reference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="story.xml"/></Relationships>`),
    "word/story.xml": encode(`<w:${tag} ${ns}><w:p>${content}</w:p></w:${tag}>`)
  });
}
for (const kind of ["header", "footer"] as const) for (const complex of [false, true])
it(`keeps ${kind} field boundaries, escaped text and resolved style (${complex})`, async () => {
  const cache = " A  {old} \\ Ω 🚀 ";
  const input = source(kind, textRun("Before ") + field('STYLEREF "R&D {Name} \\"quoted\\" Ω"', cache, complex)
    + field(' styleref "Family Name" \\* mergeformat '.padEnd(256), "", complex)
    + field('IF 1 < 2 "Yes" "No"', "Cached", complex) + field("STYLEREF Other", "Second", complex)
    + textRun(" After") + field("PAGE", "99", false));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), story = groups(rtf, kind + " ")[0]!;
  const fields = groups(story, "field");
  assert.equal(fields.length, 5);
  assert.ok(fields[0]!.includes(String.raw`{\*\fldinst STYLEREF "R&D \{Name\} \\"quoted\\" \u937?"}`), fields[0]);
  assert.ok(fields[1]!.includes('{\\*\\fldinst STYLEREF "Family Name"}'));
  assert.ok(fields[2]!.includes('\\fldinst IF 1 < 2 "Yes" "No"'));
  assert.ok(fields[4]!.includes("\\fldinst PAGE"));
  assert.deepEqual(fields.map(field => inspect(field).text), [cache, "", "Cached", "Second", "1"]);
  assert.equal(inspect(story.replace(`\\${kind} `, "")).text, `Before ${cache}CachedSecond After1\n`);
  for (const index of [0, 2, 3]) for (const run of inspect(fields[index]!).runs) {
    assert.equal(Boolean(run.bold), !complex);
    assert.equal(Boolean(run.italic), complex);
  }
  assert.equal(inspect(rtf.replace(story, "")).text, "Body\n");
});

it("exports live story STYLEREF through the file SDK", async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-styleref/custom-footer-complex.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = await runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write() {}}});
    assert.equal(result.exitCode, 0);
    const story = groups(decode(await readFuseFile(fs, "/source.rtf")), "footer ")[0]!;
    assert.ok(story.includes('\\fldinst STYLEREF "Section Title"'));
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF story style reference export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-styleref/custom-footer-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst STYLEREF ")) {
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

for (const complex of [false, true]) it(`rejects malformed and oversized story style reference fields atomically (${complex})`, async () => {
  for (const instruction of ['STYLEREF', 'STYLEREF ""', 'STYLEREF "Unclosed', 'STYLEREF "Name"extra', 'STYLEREF Name extra', 'STYLEREF Name \\n', 'STYLEREF 1', 'STYLEREF "1"', 'STYLEREF Name'.padEnd(257)]) {
    const input = source("header", field(instruction, "Cache", complex)), saved = encode("previous RTF");
    const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
  }
});

it("bounds story style reference caches before RTF publication", async () => {
  const input = source("footer", field("STYLEREF Name", "cache ".repeat(10000), true)), saved = encode("previous RTF");
  const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.rtf"), saved);
});
