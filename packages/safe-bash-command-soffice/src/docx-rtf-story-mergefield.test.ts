import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-odt-story-mergefield/expected.json" with {type: "json"};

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
// RTF SHA-256 in fixture order:
// 5aa95fa290b075682a9b4472790db504f46b1d0a8f233edbf310f6656115cb8e
// 6da1373e90206234e2a55d5f924224a2e8a84af9f0ae5272599a4317321bd0d7
// a4db4a0eaaaf8c25fe4de835c967bfb8f982f54c17452af04e8f091c26df0e1e
// 827646663b27bafda967b40d3595d1fbd3bd523778158e25700d08375656ab85
// Each original story contains fldinst MERGEFIELD FamilyName / "Family Name"
// and fldrslt Ada Lovelace. Actual WASM DOCX rereads keep the field and cache;
// editing only the column restores "Account Name" in the same story.
// MERGEFORMAT is normalized away. No live oracle or database execution.
for (const reference of references) it(`retains editable story MERGEFIELD in RTF: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-mergefield/${reference.name}.docx`, import.meta.url)));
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
    assert.ok(story.includes(`{\\*\\fldinst MERGEFIELD "${reference.attributes["column-name"]}"}`), story);
    assert.deepEqual(groups(story, "field").map(field => inspect(field).text), [reference.cache]);
    assert.equal(groups(rtf, "field").length, 1, "field stays only in its story");
    assert.equal(inspect(story.replace(`\\${reference.story} `, "")).text, reference.storyText + "\n");
    assert.equal(inspect(rtf.replace(story, "")).text, "Body page one.\nBody page two.\n");
    assert.equal(rtf.split("\\page\n").length - 1, 1);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const escapeXml = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;");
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
  const input = source(kind, textRun("Before ") + field('MERGEFIELD "R&D {Name} \\"quoted\\" Ω"', cache, complex)
    + field(' mergefield "Family Name" \\* mergeformat '.padEnd(256), "", complex)
    + field('IF 1 < 2 "Yes" "No"', "Cached", complex) + field("MERGEFIELD Other", "Second", complex)
    + textRun(" After") + field("PAGE", "99", false));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), story = groups(rtf, kind + " ")[0]!;
  const fields = groups(story, "field");
  assert.equal(fields.length, 5);
  assert.ok(fields[0]!.includes(String.raw`{\*\fldinst MERGEFIELD "R&D \{Name\} \\"quoted\\" \u937?"}`), fields[0]);
  assert.ok(fields[1]!.includes('{\\*\\fldinst MERGEFIELD "Family Name"}'));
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

for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps RTF story merge export atomic and releases scratch storage (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-story-mergefield/quoted-footer-complex.docx", import.meta.url)));
  const saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const files = new Map([["/source.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files)).exitCode, 0);
  const outputLimit = files.get("/source.rtf")!.length - 1;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst MERGEFIELD ")) {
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

for (const complex of [false, true]) it(`rejects malformed and oversized story merge fields atomically (${complex})`, async () => {
  for (const instruction of ['MERGEFIELD', 'MERGEFIELD ""', 'MERGEFIELD "Unclosed', 'MERGEFIELD "Name"extra', 'MERGEFIELD Name extra', 'MERGEFIELD Name \\* Upper', 'MERGEFIELD Name'.padEnd(257)]) {
    const input = source("header", field(instruction, "Cache", complex)), saved = encode("previous RTF");
    const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("field instruction"), result.stderr);
    assert.deepEqual(files.get("/source.docx"), input);
    assert.deepEqual(files.get("/source.rtf"), saved);
  }
});

it("bounds story merge caches before RTF publication", async () => {
  const input = source("footer", field("MERGEFIELD Name", "cache ".repeat(10000), true)), saved = encode("previous RTF");
  const files = new Map([["/source.docx", input], ["/source.rtf", saved]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("header/footer does not fit on the page"), result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  assert.deepEqual(files.get("/source.rtf"), saved);
});
