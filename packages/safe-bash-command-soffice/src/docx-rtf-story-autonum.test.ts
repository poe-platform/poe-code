import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-story-autonum.json" with {type: "json"};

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
// All three aliases export SEQ AutoNr with empty results in their original story.
// Explicit ALPHABETIC/alphabetic retains its case-sensitive switch. Actual
// uppercase header/footer RTF rereads show A/B/C on both pages; restarting
// the first field at 5 shows E/F/G. Empty live results and outer field fonts
// must survive export. Bare-reference reread loses the field name.
// Explicit Arabic/ROMAN body controls retain their format/name on actual reread;
// synthetic story controls below extend that grammar, not the recorded evidence.
// Explanatory LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// DomainMapper_Impl.cxx 6698–6720, 7702–7705 attaches all aliases to AutoNr.
// Outer field properties are required before the empty result is imported (see
// docx-rtf-autonum.test.ts). Attribution is not exact-build attestation.
// No native or live WASM oracle runs in CI.
for (const reference of references) it(`retains editable story AUTONUM in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-autonum/${reference.name}.docx`, import.meta.url)));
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
    const stories = groups(rtf, reference.story);
    assert.ok(stories.length > 0);
    const instruction = (value: string) => value.split("\\fldinst ")[1]!.split("}")[0]!.trim();
    for (const story of stories) {
      const fields = groups(story, "field");
      assert.deepEqual(fields.map(instruction), reference.fields.map(instruction));
      assert.deepEqual(fields.map(field => inspect(field).text), reference.fields.map(field => inspect(field).text));
      assert.deepEqual(fields.map(field => inspect(field).text), ["", "", ""]);
      assert.ok(fields.every(field => !field.includes("\\fldlock")));
      // Empty results cannot supply their character properties on reread.
      // Probe the outer group at the instruction boundary without a live oracle.
      const boundary = inspect(story.replace(`\\${reference.story} `, "").replaceAll("{\\*\\fldinst", " X{\\*\\fldinst")).runs.filter(run => run.value === "X");
      assert.equal(boundary.length, 3);
      for (const run of boundary) {
        assert.equal(run.size, 12);
        assert.ok(rtf.includes(`{\\f${run.font}\\fnil Arial;}`));
      }
      const visible = inspect(story.replace(`\\${reference.story} `, "")).text;
      assert.equal(visible, "Decision:  End.\n".repeat(3));
    }
    const body = stories.reduce((text, story) => text.replace(story, ""), rtf);
    assert.equal(groups(body, "field").length, 0, "sequence fields stay in their original story");
    assert.equal(inspect(body).text, "Body page one.\nBody page two.\n");
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (content: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr>${content}</w:r>`;
const textRun = (value: string, properties = "") => run(`<w:t xml:space="preserve">${escapeXml(value)}</w:t>`, properties);
function field(instruction: string, cache: string, complex: boolean, properties = "") {
  const cached = textRun(cache.slice(0, 3), properties) + textRun(cache.slice(3), properties);
  return complex ? run('<w:fldChar w:fldCharType="begin"/>') + run(`<w:instrText>${escapeXml(instruction.slice(0, 8))}</w:instrText>`)
    + run(`<w:instrText>${escapeXml(instruction.slice(8))}</w:instrText>`) + run('<w:fldChar w:fldCharType="separate"/>')
    + cached + run('<w:fldChar w:fldCharType="end"/>', properties)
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
it(`scopes empty ${kind} AUTONUM fields, explicit formats and outer styles (${complex})`, async () => {
  const surrounding = '<w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>';
  const styled = '<w:rFonts w:ascii="Courier New"/><w:sz w:val="37"/><w:b/><w:i/><w:u w:val="single"/><w:strike/><w:color w:val="FF0000"/><w:kern w:val="2"/>';
  const control = '<w:rFonts w:ascii="Times New Roman"/><w:sz w:val="19"/><w:kern w:val="0"/>';
  const input = source(kind, textRun("Before ", surrounding)
    + field('AUTONUM \\* ROMAN'.padEnd(256), '91 {old} \\ Ω\t\n', complex, styled)
    + field('AUTONUMLGL \\* Arabic', "92", complex, control)
    + field("AUTONUMOUT", "", complex, surrounding)
    + field('SEQ Figure \\r 7 \\* roman', "77", complex, control)
    + field('MERGEFIELD Name', "Ada", complex, surrounding)
    + field("PAGE", "99", complex, surrounding) + textRun(" After", surrounding));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), stories = groups(rtf, kind);
  assert.equal(stories.length, 1);
  const story = stories[0]!, fields = groups(story, "field");
  assert.deepEqual(fields.map(field => field.split("\\fldinst ")[1]!.split("}")[0]),
    ['SEQ AutoNr \\\\* ROMAN', 'SEQ AutoNr \\\\* ARABIC', 'SEQ AutoNr', 'SEQ Figure \\\\* roman', 'MERGEFIELD "Name"', 'PAGE']);
  assert.deepEqual(fields.map(field => inspect(groups(rtf, "colortbl").join("") + field).text), ["", "", "", "77", "Ada", "1"]);
  assert.ok(fields.every(field => !field.includes("\\fldlock")));
  const visible = groups(rtf, "colortbl").join("") + story.replace(`\\${kind} `, "");
  const boundary = inspect(visible.replaceAll("{\\*\\fldinst", " X{\\*\\fldinst")).runs.filter(run => run.value === "X");
  for (const [index, family, size] of [[0, "Courier New", 18.5], [1, "Times New Roman", 9.5]] as const) {
    const run = boundary[index]!;
    assert.ok(rtf.includes(`{\\f${run.font}\\fnil ${family};}`), JSON.stringify({index, family, run, rtf}));
    assert.equal(run.size, size);
    assert.equal(run.bold, index === 0);
    assert.equal(run.italic, index === 0);
    assert.equal(run.strike, index === 0);
    assert.equal(run.underline, index === 0 ? 1 : 0);
    assert.equal(run.color, index === 0 ? 0xff0000 : 0);
    assert.equal(run.autoKerning, index === 0);
  }
  const {runs, text} = inspect(visible);
  assert.equal(text, "Before 77Ada1 After\n");
  assert.ok(runs.every(run => !run.bold && !run.italic && !run.strike && !run.underline));
  assert.equal(groups(rtf.replace(story, ""), "field").length, 0);
  assert.deepEqual(files.get("/source.docx"), input);
});

for (const complex of [false, true]) it(`bounds story AUTONUM instructions and caches atomically (${complex})`, async () => {
  for (const [instruction, cache, diagnostic] of [
    ...['AUTONUM \\* MERGEFORMAT', 'AUTONUM \\* ARABIC', 'AUTONUM \\* arabic', 'AUTONUM \\* Alphabetic', 'AUTONUM \\* ALPHABETIC extra', 'AUTONUM \\* alphabetic'.padEnd(257), 'AUTONUM extra', 'AUTONUM \\*', 'AUTONUM \\* ROMAN extra', 'AUTONUM \\r 7', 'AUTONUM \\* UNKNOWN', 'AUTONUM \\* Roman', 'AUTONUM'.padEnd(257)]
      .map(instruction => [instruction, "91", "field instruction"]),
    ["AUTONUM", "cache ".repeat(10000), "header/footer does not fit on the page"]
  ]) {
    const input = source("header", field(instruction!, cache!, complex)), saved = encode("previous RTF");
    const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(diagnostic!), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
    assert.equal(files.size, 2);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF story AUTONUM export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-autonum/footer-complex-alphabetic.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst SEQ ")) {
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
