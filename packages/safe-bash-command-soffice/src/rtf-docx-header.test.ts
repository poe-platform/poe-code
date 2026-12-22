import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-header-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Only the default header is qualified.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), document = parseXml(decode(parts.get("word/document.xml")!));
  const all = [...elements(document)], references = all.filter(n => n.name === "w:headerReference");
  assert.ok(references.length <= 1);
  let header: string | null = null;
  if (references.length) {
    const reference = references[0]!;
    assert.equal(attr(reference, "w:type"), "default");
    assert.ok(all.find(n => n.name === "w:sectPr")!.children.includes(reference));
    const relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels")!));
    const matching = relationships.children.filter(n => attr(n, "Id") === attr(reference, "r:id"));
    assert.equal(matching.length, 1);
    assert.equal(attr(matching[0]!, "Type"), "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header");
    const path = "word/" + attr(matching[0]!, "Target");
    const types = parseXml(decode(parts.get("[Content_Types].xml")!));
    assert.equal(attr(types.children.find(n => attr(n, "PartName") === "/" + path)!, "ContentType"), "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml");
    const story = parseXml(decode(parts.get(path)!));
    assert.equal(story.name, "w:hdr");
    assert.ok([...elements(story)].filter(n => n.name === "w:rFonts").every(n => attr(n, "w:ascii") === "Calibri"), "keep the fixture's authored header font");
    header = [...elements(story)].filter(n => n.name === "w:t").map(n => n.text).join("");
  } else assert.equal([...parts.keys()].some(name => name.startsWith("word/header")), false);
  const body = all.find(n => n.name === "w:body")!.children.filter(n => n.name !== "w:sectPr");
  return {parts, header, body, text: body.map(p => [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join("")), headerDistance: all.find(n => n.name === "w:pgMar")?.attributes.find(a => a.name === "w:header")?.value ?? null};
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};

for (const route of ["file", "sync"] as const)
it(`preserves recorded default RTF headers separately from the DOCX body (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  let control: ReturnType<typeof inspect> | undefined, footer: ReturnType<typeof inspect> | undefined;
  try {
    for (const sample of cases) {
      const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
      assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
      await writeFuseFile(fs, "/input.rtf", input);
      const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
      assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
      const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
      control ??= actual;
      assert.equal(actual.header, sample.header, sample.name);
      assert.equal(actual.headerDistance, sample.headerDistance, sample.name);
      assert.deepEqual(actual.text, sample.body);
      assert.deepEqual(actual.body, control.body, "header serialization must leave every body property unchanged");
      for (const [name, bytes] of control.parts) if (name !== "word/document.xml" && name !== "[Content_Types].xml") assert.deepEqual(actual.parts.get(name), bytes, name);
      if (sample.name === "none") assert.equal(createHash("sha256").update(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).digest("hex"), route === "sync" ? "051e7b52d716d326a72c84256dce1096814278d896255aa037222fa610cb6ad1" : "4cd4ad6e29a8e145407ad76e03c0a24c1326c33cf997ba115f7bdf21a979cfe9", "no-story control stays byte-identical");
      if (sample.name === "footer") footer = actual;
      if (sample.name === "both") for (const [name, bytes] of footer!.parts) if (name.startsWith("word/footer")) assert.deepEqual(actual.parts.get(name), bytes, "existing footer stays intact");
      assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    }
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const)
it(`keeps header relationships alongside tab settings and isolates successive documents (${route})`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    const styled = cases[1]!.rtf.replace("HEADER.", " A & <B> ").replace("headery720", "headery480").replace("FIRST.", String.raw`FIRST.\tab T`);
    const sources = [styled, cases[0]!.rtf, cases[1]!.rtf];
    const files = new Map(sources.map((rtf, index) => [`/${index}.rtf`, encode(rtf)]));
    for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
    const args = ["--convert-to", "docx", ...files.keys()];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const outputs = [];
    for (let index = 0; index < sources.length; index++) outputs.push(inspect(route === "sync" ? files.get(`/${index}.docx`)! : await readFuseFile(fs, `/${index}.docx`)));
    assert.deepEqual(outputs.map(output => output.header), [" A & <B> ", null, "HEADER."]);
    assert.deepEqual(outputs.map(output => output.headerDistance), ["480", null, "720"]);
    const parts = outputs[0]!.parts, relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels")!));
    assert.equal(new Set(relationships.children.map(node => attr(node, "Id"))).size, relationships.children.length);
    assert.ok(relationships.children.some(node => attr(node, "Target") === "settings.xml"));
    assert.ok(parts.has("word/settings.xml"));
    for (let index = 0; index < sources.length; index++) assert.deepEqual(route === "sync" ? files.get(`/${index}.rtf`) : await readFuseFile(fs, `/${index}.rtf`), encode(sources[index]!));
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const)
it(`exposes editable default headers through ${route}`, async () => {
  const input = encode(cases[1]!.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.equal(inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).header, "HEADER.");
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel", "publish"] as const)
it(`bounds DOCX header IO and cleans up on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(cases[1]!.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let serialized = false, opened = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<w:hdr")) {serialized = true; if (mode === "cancel") controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await execution).exitCode, 0);
    assert.equal(inspect(await readFuseFile(backing, "/input.docx")).header, "HEADER.");
  } else {
    await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serialized, mode !== "input limit");
  if (mode !== "input limit") assert.ok(opened > 0);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
