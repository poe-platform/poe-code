import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-story-formula/wasm.json" with {type: "json"};
import rtfReferences from "./fixtures/docx-story-formula/rtf.json" with {type: "json"};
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

function groups(rtf: string, marker: string) {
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
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, LibreOfficeDev 24.8.8.0.0 Emscripten.
// Actual RTF-to-DOCX rereads restore the instruction in the original story;
// RTF-to-PDF rereads retain 77 on both pages. Story definitions may duplicate.
// Explanatory source d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// ww8atr.cxx SwFieldIds::Table prefixes the trimmed formula with " =";
// RtfAttributeOutput::WriteField_Impl preserves the expanded cache.
// These compact recordings require no live oracle or native LibreOffice.
for (const reference of references) it(`retains editable arithmetic RTF in its story: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-formula/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const recorded = rtfReferences.find(item => item.name === reference.name)!;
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
    const stories = groups(rtf, `{\\${reference.story} `);
    assert.ok(stories.length > 0);
    for (const story of stories) {
      const fields = groups(decode(story), "{\\field");
      assert.equal(fields.length, 1, "each retained story must contain its editable formula");
      assert.equal(decode(fields[0]).split("\\fldinst ")[1]!.split("}")[0], reference.rereadInstruction);
      assert.ok(recorded.field.includes(reference.rereadInstruction));
      assert.equal(inspect(fields[0]!).text, inspect(encode(recorded.field)).text);
      assert.equal(inspect(fields[0]!).text, reference.cache);
      assert.ok(inspect(fields[0]!).runs.every(run => run.size === 12 && run.font !== 0));
      assert.ok(!decode(fields[0]).includes("\\fldlock"));
      assert.equal(inspect(story).text.trimEnd(), reference.storyText);
    }
    const body = stories.reduce((text, story) => text.replace(decode(story), ""), rtf);
    assert.equal(groups(body, "{\\field").length, 0, "story formulas must not migrate into the body");
    assert.equal(inspect(encode(body)).text, reference.txt);
    assert.ok(rtf.includes("\\fnil Arial;"));
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escapeXml(value)}</w:t></w:r>`;
function source(complex: boolean, cache: string, instruction = "= (2 + 3) * 4") {
  const field = (instruction: string, cache: string) => complex
    ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escapeXml(instruction.slice(0, 4))}</w:instrText></w:r><w:r><w:instrText>${escapeXml(instruction.slice(4))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:rPr><w:i/><w:color w:val="663399"/></w:rPr><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escapeXml(instruction)}">${cache}</w:fldSimple>`;
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const story = run("Before ") + field(instruction, run(cache.slice(0, 1), "<w:b/>") + run(cache.slice(1), "<w:b/>"))
    + field("= 2 + 3", run("88", "<w:b/>")) + run(" After")
    + field("SEQ Figure \\r 5 \\* ROMAN", run("V")) + field("PAGE", run("99")) + field('FILLIN "Prompt"', run("Fill"));
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p>${run("Body")}</w:p><w:sectPr><w:headerReference w:type="default" r:id="story"/></w:sectPr></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="story" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="story.xml"/></Relationships>'),
    "word/story.xml": encode(`<w:hdr ${ns}><w:p>${story}</w:p></w:hdr>`)
  });
}
for (const complex of [false, true]) it(`preserves story formula boundaries, escaped caches and resolved style (${complex})`, async () => {
  for (const cache of ["77", "", " A  & <B> Ω {old} \\ cache "]) {
    const files = new Map([["/source.docx", source(complex, cache)]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const rtf = decode(files.get("/source.rtf"));
    const palette = groups(rtf, "{\\colortbl")[0]!;
    const story = groups(rtf, "{\\header ")[0]!;
    const fields = groups(decode(story), "{\\field");
    assert.deepEqual(fields.slice(0, 4).map(field => decode(field).split("\\fldinst ")[1]!.split("}")[0]),
      ["=(2 + 3) * 4", "=2 + 3", "SEQ Figure \\\\* ROMAN", "PAGE"]);
    assert.ok(decode(fields[4]).includes("\\fldinst{ FORMTEXT }"));
    assert.deepEqual(fields.map(field => inspect(encode(decode(palette) + decode(field))).text), [cache, "88", "V", "1", "Fill"]);
    assert.equal(inspect(encode(decode(palette) + decode(story))).text, `Before ${cache}88 AfterV1Fill\n`);
    for (const field of fields.slice(0, 2)) {
      assert.ok(inspect(encode(decode(palette) + decode(field))).runs.every(run => complex
        ? run.italic && !run.bold && run.color === 0x663399 : run.bold && !run.italic));
    }
  }
});

for (const complex of [false, true]) it(`keeps unsupported story formulas and excessive caches bounded (${complex})`, async () => {
  for (const [instruction, cache] of [
    ["= SUM(ABOVE)", "77"], ["= A1 + 2", "77"], ['= 2 + \\# "0.00"', "77"],
    ["= 2 + 3".padEnd(257), "77"], ["= 2 + 3", "cache ".repeat(10000)]
  ]) {
    const input = source(complex, cache!, instruction), saved = encode("previous RTF");
    const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(cache!.length > 1000 ? "header/footer does not fit on the page" : "field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
  }
});

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps story RTF formula export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-story-formula/precedence-footer-complex.docx`, import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst =")) {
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
