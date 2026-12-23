import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-docx-empty-paragraphs.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function paragraphs(bytes: Uint8Array) {
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  return root.children.find(n => n.name === "w:body")!.children.filter(n => n.name === "w:p");
}
function paragraphText(p: XmlElement) {
  return p.children.filter(n => n.name === "w:r").flatMap(r => r.children).map(n => n.name === "w:t" ? n.text : n.name === "w:br" ? "\n" : "").join("");
}

for (const route of ["sync", "file", "async", "command"] as const) for (const sample of recorded.records) {
  if ((route === "async" || route === "command") && sample.name !== "two-blanks") continue;
  it(`preserves recorded RTF DOCX paragraphs: ${sample.name} (${route})`, async t => {
    const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = paragraphs(buffered ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.map(paragraphText), sample.paragraphs.map(p => p.text));
    for (const [i, p] of actual.entries()) if (!sample.paragraphs[i]!.text) {
      const mark = p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:rPr");
      assert.equal(attr(mark?.children.find(n => n.name === "w:rFonts"), "w:ascii"), sample.paragraphs[i]!.font);
      assert.equal(Number(attr(mark?.children.find(n => n.name === "w:sz"), "w:val")) / 2, sample.paragraphs[i]!.size);
    }
    assert.deepEqual(buffered ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  });
}

for (const route of ["sync", "file"] as const)
it(`retains empty paragraph formatting without inheriting the preceding run (${route})`, async t => {
  const input = encode(String.raw`{\rtf1\ansi{\fonttbl{\f0 Times New Roman;}{\f1 Arial;}}\f0\fs24 Alpha\par\pard\qc\li240\sb120\sa180\f1\fs36\b\i\par\pard\plain\f0\fs24 Beta\par}`);
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = paragraphs(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.map(paragraphText), ["Alpha", "", "Beta"]);
  const properties = actual[1]!.children.find(n => n.name === "w:pPr")!.children;
  assert.equal(attr(properties.find(n => n.name === "w:jc"), "w:val"), "center");
  assert.equal(attr(properties.find(n => n.name === "w:ind"), "w:left"), "240");
  assert.equal(attr(properties.find(n => n.name === "w:spacing"), "w:before"), "120");
  assert.equal(attr(properties.find(n => n.name === "w:spacing"), "w:after"), "180");
  const mark = properties.find(n => n.name === "w:rPr")!.children;
  assert.equal(attr(mark.find(n => n.name === "w:rFonts"), "w:ascii"), "Arial");
  assert.equal(attr(mark.find(n => n.name === "w:sz"), "w:val"), "36");
  assert.ok(mark.some(n => n.name === "w:b"));
  assert.ok(mark.some(n => n.name === "w:i"));
});

for (const route of ["sync", "file"] as const)
it(`preserves paragraphs containing only marks without adding an EOF paragraph (${route})`, async t => {
  const input = encode(String.raw`{\rtf1\ansi\fs24\par{\fs36\par}\par}`), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/input.rtf", input);
  const args = ["--convert-to", "docx", "/input.rtf"];
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = paragraphs(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  assert.deepEqual(actual.map(paragraphText), ["", "", ""]);
  assert.deepEqual(actual.map(p => attr(p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:sz"), "w:val")), ["24", "36", "24"]);
});

for (const mode of ["success", "input limit", "output limit", "cancel", "publish"] as const)
it(`keeps empty-paragraph output bounded and atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(String.raw`{\rtf1\ansi\fs24` + String.raw`\par`.repeat(64) + "}"), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(), write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode === "cancel" && new TextDecoder().decode(bytes).includes("<w:pPr>")) controller.abort(failure);
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(paragraphs(await readFuseFile(backing, "/input.docx")).map(paragraphText), Array<string>(64).fill(""));
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.equal(scratch.size, 0);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
