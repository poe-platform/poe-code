import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {rtfTextSteps} from "./rtf-text.js";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import inputs from "./fixtures/docx-odt-docvariable/reference.json" with {type: "json"};
import reference from "./fixtures/docx-rtf-docvariable.json" with {type: "json"};
import storyInputs from "./fixtures/docx-odt-story-docvariable/reference.json" with {type: "json"};
import storyReference from "./fixtures/docx-rtf-story-docvariable.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const input = (parts: Record<string, string>) => createStoredZipArchive(Object.fromEntries(Object.entries(parts).map(([name, value]) => [name, encode(value)])));
function groups(rtf: string, token: string) {
  const result: string[] = [];
  let start = rtf.indexOf(token);
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    result.push(rtf.slice(start, end));
    start = rtf.indexOf(token, end);
  }
  return result;
}
function text(rtf: string) {
  const bytes = encode(rtf), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let result = "";
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") result += event.value;
    step = parser.next(value);
  }
  return result;
}

// Frozen WASM results: editing only docvar (even without fldlock) did not
// recalculate its display on reread. Preserve identity and cache, not that claim.
for (const expected of reference.cases) it(`preserves locked editable DOCVARIABLE in RTF: ${expected.id}`, async () => {
  const recorded = inputs.cases.find(item => item.id === expected.id)!;
  const source = input(recorded.parts), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const rtf = decode(await readFuseFile(fs, "/output/input.rtf")), fields = groups(rtf, "{\\field");
    assert.equal(fields.length, expected.fields.length);
    assert.ok(fields[0]!.startsWith(`{\\field\\fldlock{\\*\\fldinst DOCVARIABLE "${recorded.fields[0]!.name}"}`), fields[0]);
    assert.deepEqual(fields.map(text), expected.fields.map(text));
    assert.deepEqual(groups(rtf, "{\\*\\docvar").sort(), [...expected.declarations].sort());
    assert.ok(text(rtf).includes(`Project: ${recorded.fields[0]!.value} End.`));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
  } finally {await fs.destroy();}
});

for (const expected of storyReference.cases) it(`preserves locked editable DOCVARIABLE in its RTF story: ${expected.id}`, async () => {
  const recorded = storyInputs.cases.find(item => item.id === expected.id)!;
  const source = input(recorded.parts), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", source);
    let stderr = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const rtf = decode(await readFuseFile(fs, "/output/input.rtf"));
    const stories = groups(rtf, `{\\${recorded.story} `);
    assert.equal(stories.length, 1);
    const fields = groups(stories[0]!, "{\\field");
    assert.equal(fields.length, expected.fields.length);
    assert.ok(fields[0]!.startsWith('{\\field\\fldlock{\\*\\fldinst DOCVARIABLE "ProjectLabel"}'), fields[0]);
    assert.deepEqual(fields.map(text), expected.fields.map(text));
    assert.deepEqual(groups(rtf, "{\\*\\docvar").sort(), [...expected.declarations].sort());
    assert.ok(text(stories[0]!).includes("Project: Approved plan End."));
    assert.equal(groups(rtf, "{\\field").length, fields.length);
    assert.ok(fields[0]!.includes("\\fs24"));
    assert.ok(text(rtf).includes("Body page one."));
    assert.ok(text(rtf).includes("Body page two."));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(entry => decode(entry.name)), ["input.rtf"]);
  } finally {await fs.destroy();}
});

const escape = (value: string) => value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll('"', "&quot;").replaceAll("\r", "&#13;").replaceAll("\n", "&#10;").replaceAll("\t", "&#9;");
const run = (value: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${escape(value)}</w:t></w:r>`;
function field(instruction: string, cache: string, complex: boolean) {
  return complex ? `<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>${escape(instruction.slice(0, 8))}</w:instrText></w:r><w:r><w:instrText>${escape(instruction.slice(8))}</w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>${cache}<w:r><w:fldChar w:fldCharType="end"/></w:r>`
    : `<w:fldSimple w:instr="${escape(instruction)}">${cache}</w:fldSimple>`;
}
function document(body: string, variables?: {name: string; value: string}[]) {
  return input({"word/document.xml": `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${body}</w:p></w:body></w:document>`,
    ...(variables ? {"word/settings.xml": `<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docVars>${variables.map(({name, value}) => `<w:docVar w:name="${escape(name)}" w:val="${escape(value)}"/>`).join("")}</w:docVars></w:settings>`} : {})});
}
async function convert(source: Uint8Array) {
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), source);
  return decode(files.get("/input.rtf"));
}

for (const recorded of storyInputs.cases) it(`shares story and body declarations, including empty and missing values: ${recorded.id}`, async () => {
  for (const value of ["Approved plan", "", undefined]) {
    const parts: Record<string, string> = {...recorded.parts}, path = `word/parity-${recorded.story}.xml`;
    parts[path] = parts[path]!.replaceAll("ProjectLabel", "projectlabel");
    parts["word/document.xml"] = parts["word/document.xml"]!.replace("<w:body>", `<w:body><w:p>${field("DOCVARIABLE ProjectLabel", run("Body cache"), false)}</w:p>`);
    if (value === undefined) delete parts["word/settings.xml"];
    else parts["word/settings.xml"] = parts["word/settings.xml"]!.replace('w:val="Approved plan"', `w:val="${value}"`);
    const rtf = await convert(input(parts)), fields = groups(rtf, "{\\field");
    assert.deepEqual(fields.map(text), [value ?? "Old variable", value ?? "Old variable"]);
    assert.ok(fields.every(group => group.startsWith('{\\field\\fldlock{\\*\\fldinst DOCVARIABLE "projectlabel"}')));
    const declarations = groups(rtf, "{\\*\\docvar");
    assert.equal(declarations.length, value === undefined ? 1 : 2);
    assert.ok(declarations.includes(`{\\*\\docvar {projectlabel}{${value ?? "Old variable"}}}`));
    assert.ok(text(groups(rtf, `{\\${recorded.story} `)[0]!).includes(`Project: ${value ?? "Old variable"} End.`));
  }
});

it("retains adjacent story fields, split cached text, escapes and result formatting", async () => {
  const parts: Record<string, string> = {...storyInputs.cases[0]!.parts};
  delete parts["word/settings.xml"];
  const name = 'R&D {Name} "quoted" Ω', cache = "Old 🚀 {value} \\";
  parts["word/parity-header.xml"] = '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p>'
    + run("Before ") + field(`DOCVARIABLE "${name.replaceAll('"', '\\"')}"`, run(cache.slice(0, 4)) + run(cache.slice(4)), true)
      .replace('<w:fldChar w:fldCharType="end"/>', '<w:rPr><w:b/><w:u w:val="single" w:color="FF0000"/></w:rPr><w:fldChar w:fldCharType="end"/>')
    + field('DOCVARIABLE Empty', "", false) + run(" After") + '</w:p></w:hdr>';
  const rtf = await convert(input(parts)), story = groups(rtf, "{\\header ")[0]!, fields = groups(story, "{\\field");
  assert.deepEqual(fields.map(text), [cache, ""]);
  assert.ok(fields[0]!.includes(String.raw`DOCVARIABLE "R&D \{Name\} \\"quoted\\" \u937?"`));
  assert.ok(fields[0]!.includes("\\b"));
  assert.ok(fields[0]!.includes("\\ulc1"));
  assert.ok(rtf.includes("\\red255\\green0\\blue0;"));
  assert.equal(groups(rtf, "{\\*\\docvar").length, 2);
  assert.ok(rtf.includes('{\\*\\docvar {Empty}{}}'));
  assert.ok(text(story).includes(`Before ${cache} After`));
});

it("streams long resolved story values through the shared RTF field encoder", async t => {
  const parts: Record<string, string> = {...storyInputs.cases[0]!.parts}, value = "é🚀<& \\{}".repeat(3000);
  parts["word/settings.xml"] = parts["word/settings.xml"]!.replace('w:val="Approved plan"', `w:val="${escape(value)}"`);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const rtf = await convert(input(parts));
  assert.deepEqual(groups(groups(rtf, "{\\header ")[0]!, "{\\field").map(text), [value]);
  assert.equal(groups(rtf, "{\\*\\docvar").length, 2);
});

it("rejects malformed story fields and oversized caches before replacing RTF output", async () => {
  for (const instruction of ["DOCVARIABLE", 'DOCVARIABLE &quot;unclosed', "DOCVARIABLE ProjectLabel \\unsupported", "DOCVARIABLE " + "a".repeat(260), "oversized cache"]) {
    const parts: Record<string, string> = {...storyInputs.cases[0]!.parts}, path = "word/parity-header.xml";
    parts[path] = instruction === "oversized cache" ? parts[path]!.replace("Old variable", "cache".repeat(10000)) : parts[path]!.replace('DOCVARIABLE &quot;ProjectLabel&quot;', instruction);
    const source = input(parts), previous = encode("saved RTF"), files = new Map([["/input.docx", source], ["/input.rtf", previous]]);
    const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes(instruction === "oversized cache" ? "header/footer does not fit" : "field instruction"), result.stderr);
    assert.deepEqual(files.get("/input.docx"), source);
    assert.deepEqual(files.get("/input.rtf"), previous);
  }
});

for (const complex of [false, true]) it(`keeps empty fields, split caches and adjacent field boundaries (${complex})`, async t => {
  const cache = "x".repeat(16383) + "🚀 {old} \\ cache";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const rtf = await convert(document(run("Before ") + field('DOCVARIABLE "Empty"', run("stale"), complex)
    + field('DOCVARIABLE "Defined"', "", complex)
    + field('DOCVARIABLE "Missing" \\* MERGEFORMAT', run(cache.slice(0, 100), "<w:b/>") + run(cache.slice(100), "<w:i/>"), complex)
    + field('DOCVARIABLE "missing"', run("ignored"), complex)
    + field("PAGE", run("99"), false) + field("UNKNOWN", run("opaque"), false)
    + field('DOCVARIABLE "EmptyMissing"', "", complex) + run(" After"), [{name: "Empty", value: ""}, {name: "Defined", value: "Approved"}]));
  const fields = groups(rtf, "{\\field");
  assert.deepEqual(fields.map(text), ["", "Approved", cache, cache, "1", ""]);
  assert.equal(rtf.split("\\fldinst DOCVARIABLE ").length - 1, 5);
  assert.equal(rtf.split("\\fldlock").length - 1, 5);
  assert.ok(rtf.includes('{\\*\\docvar {EmptyMissing}{}}'));
  assert.equal(groups(rtf, "{\\*\\docvar").length, 4);
  assert.ok(text(rtf).includes(`Before Approved${cache}${cache}1opaque After`));
});

it("escapes field names and streams long resolved values into field and declaration", async t => {
  const name = 'R&D {Name} "quoted" Ω', value = "é🚀<& \\{}".repeat(3000);
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    return write.call(this, position, bytes);
  });
  const rtf = await convert(document(field(`DOCVARIABLE "${name.replaceAll('"', '\\"')}"`, run("stale"), false), [{name, value}]));
  assert.ok(rtf.includes(String.raw`{\*\fldinst DOCVARIABLE "R&D \{Name\} \\"quoted\\" \u937?"}`));
  assert.deepEqual(groups(rtf, "{\\field").map(text), [value]);
  assert.equal(groups(rtf, "{\\*\\docvar").length, 1);
});

it("synthesizes declarations without settings and leaves malformed instructions opaque", async () => {
  const instructions = ['DOCVARIABLE', 'DOCVARIABLE ""', 'DOCVARIABLE "Unclosed', 'DOCVARIABLE "Name"extra', 'DOCVARIABLE Client Name', 'DOCVARIABLE "Missing" \\unsupported', `DOCVARIABLE ${"a".repeat(260)}`];
  const rtf = await convert(document(field('DOCVARIABLE "Missing"', run("Old variable"), true)
    + instructions.map(instruction => field(instruction, run("opaque"), false) + field(instruction, run("opaque"), true)).join("")));
  assert.equal(groups(rtf, "{\\field").length, 1);
  assert.deepEqual(groups(rtf, "{\\*\\docvar"), ['{\\*\\docvar {Missing}{Old variable}}']);
  assert.ok(text(rtf).includes("Old variable" + "opaque".repeat(instructions.length * 2)));
});

for (const recorded of [inputs.cases[0]!, storyInputs.cases[0]!, storyInputs.cases[2]!])
for (const mode of ["storage failure", "cancel storage", "cancel publication", "output limit"] as const)
it(`keeps DOCVARIABLE export atomic and releases scratch storage (${recorded.id}, ${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const source = input(recorded.parts), saved = encode("previous RTF"), scratch = new Set<unknown>();
  const outputLimit = encode(await convert(source)).length - 1;
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst DOCVARIABLE ")) {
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
    await writeFuseFile(backing, "/input.docx", source); await writeFuseFile(backing, "/input.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      ...(mode === "output limit" ? {limits: {maxOutputBytes: outputLimit}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(pending, error => error === failure);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), source);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
