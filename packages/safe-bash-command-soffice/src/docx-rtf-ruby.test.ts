import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/docx-rtf-ruby/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-ruby/${name}.docx`, import.meta.url)));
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
function fields(rtf: string) {
  const fields: string[] = [];
  let start = rtf.indexOf("{\\field");
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    fields.push(rtf.slice(start, end));
    start = rtf.indexOf("{\\field", end);
  }
  return fields;
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Original DOCX bytes and EQ instructions;
// mixed-font and large annotation exports are structural, not exact-layout controls.
for (const reference of references) it(`exports editable DOCX ruby to RTF: ${reference.name}`, async () => {
  const input = fixture(reference.name), original = input.slice(), files = new Map([["/source.docx", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const result = await runSofficeCli(["--headless", "--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf"));
  assert.deepEqual(fields(rtf).map(field => inspect(rtf.slice(0, rtf.indexOf("\\sectd")) + field.replace("{\\*\\fldinst", "{") + "}").text.trim()),
    reference.instructions.map(instruction => inspect(`{\\rtf1 ${instruction}}`).text));
  const visible = reference.name === "pair" ? "Before  between  after" : reference.instructions.length ? "Before  after" : reference.name === "literal" ? "Before Basehint after" : "Before Base after";
  assert.equal(inspect(rtf).text.trim(), visible);
  const boundaries = inspect(rtf.replaceAll("{\\*\\fldinst", " X{\\*\\fldinst")).runs.filter(run => run.value === "X");
  assert.deepEqual(boundaries.map(run => run.size), reference.instructions.map(() => reference.name === "font-next-mixed-center" ? 24 : reference.name === "font-next-widebase-center" ? 18 : 12));
  assert.deepEqual(files.get("/source.docx"), original);
});

it("edits one annotation without changing either base or the next ruby", async () => {
  const parts = readZipArchiveEntries(fixture("pair"));
  const xml = decode(parts.get("word/document.xml"));
  assert.ok(xml.includes(">hint</w:t>"));
  parts.set("word/document.xml", encode(xml.replace(">hint</w:t>", ">read</w:t>")));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), header = rtf.slice(0, rtf.indexOf("\\sectd"));
  assert.deepEqual(fields(rtf).map(field => inspect(header + field.replace("{\\*\\fldinst", "{") + "}").text.trim()),
    references.find(item => item.name === "pair")!.instructions.map(instruction => inspect(`{\\rtf1 ${instruction}}`).text.replace("(hint)", "(read)")));
  assert.deepEqual(files.get("/source.docx"), input);
  files.set("/reread.rtf", files.get("/source.rtf")!);
  const reread = await runSofficeCli(["--convert-to", "docx", "/reread.rtf"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
  const root = parseXml(decode(readZipArchiveEntries(files.get("/reread.docx")!).get("word/document.xml")));
  const text = (node: XmlElement) => [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join("");
  assert.deepEqual([...elements(root)].filter(node => node.localName === "ruby").map(node => ({
    annotation: text(node.children.find(child => child.localName === "rt")!),
    base: text(node.children.find(child => child.localName === "rubyBase")!)
  })), [{annotation: "read", base: "Base"}, {annotation: "note", base: "Other"}]);
});

for (const alignment of ["center", "left", "right", "distributeSpace"]) it(`keeps ${alignment} ruby in its table cell`, async () => {
  const parts = readZipArchiveEntries(fixture(`next-body-${alignment}`));
  const xml = decode(parts.get("word/document.xml")), start = xml.indexOf("<w:p>"), end = xml.indexOf("</w:p>", start) + 6;
  assert.ok(start >= 0 && end > start);
  parts.set("word/document.xml", encode(xml.slice(0, start) + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="6000" w:type="dxa"/></w:tcPr>' + xml.slice(start, end) + '</w:tc></w:tr></w:tbl>' + xml.slice(end)));
  const files = new Map([["/source.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf"));
  assert.equal(fields(rtf).length, 1);
  assert.ok(rtf.indexOf("\\trowd") < rtf.indexOf("{\\field"));
  assert.ok(rtf.indexOf("{\\field") < rtf.indexOf("\\cell", rtf.indexOf("{\\field")));
});

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps DOCX ruby RTF output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("pair"), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("\\fldinst EQ ")) {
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
    await writeFuseFile(backing, "/source.docx", input); await writeFuseFile(backing, "/source.rtf", saved);
    const args = ["--headless", "--convert-to", "rtf", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.equal(fields(decode(await readFuseFile(backing, "/source.rtf"))).length, 2);
    } else {
      if (mode === "storage failure" || mode === "output limit") {
        assert.equal((await pending).exitCode, 1);
        assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
      } else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.rtf"), saved);
    }
    if (!mode.endsWith("limit")) assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps multiple styled base runs and UTF-8 annotation chunks separate", async () => {
  const annotation = "é".repeat(8191) + "漢字";
  const run = (text: string, style = "") => `<w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const source = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${run("Before ")}<w:r><w:ruby><w:rubyPr><w:rubyAlign w:val="distributeLetter"/><w:hps w:val="12"/></w:rubyPr><w:rt>${run(annotation)}</w:rt><w:rubyBase>${run("Bold", "<w:b/>")}${run("Plain")}</w:rubyBase></w:ruby></w:r>${run(" after")}</w:p></w:body></w:document>`)});
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/source.rtf")), visible = inspect(rtf.replace("{\\*\\fldinst", "{"));
  assert.equal(fields(rtf).length, 1);
  assert.ok(visible.text.includes(`EQ \\* jc1 \\* "Font:Arial" \\* hps12 \\o\\ad(\\s\\up 11(${annotation}),BoldPlain)`));
  const baseAt = visible.runs.findIndex((_, at) => visible.runs.slice(at, at + 9).map(run => run.value).join("") === "BoldPlain");
  assert.ok(baseAt >= 0);
  const bold = visible.runs.slice(baseAt, baseAt + 4);
  const plain = visible.runs.filter(run => run.value === "P");
  assert.ok(bold.length > 0 && bold.every(run => run.bold));
  assert.ok(plain.length > 0 && plain.every(run => !run.bold));
  assert.ok(visible.text.trimEnd().endsWith(" after"), visible.text.slice(-40));
  assert.deepEqual(files.get("/source.docx"), source);
});
