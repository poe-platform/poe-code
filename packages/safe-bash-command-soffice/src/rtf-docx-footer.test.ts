import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-footer.json" with {type: "json"};

// Default story text recorded from @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The reference DOCX rereads
// matched direct source rendering at 72/144/288 DPI. No live reference runtime.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, sample: typeof cases[number]) {
  const parts = readZipArchiveEntries(output);
  const document = decode(parts.get("word/document.xml"));
  const nodes = [...elements(parseXml(document))];
  assert.deepEqual(nodes.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), sample.body);
  // Default complex-script metadata may be explicit without changing body formatting.
  for (const run of nodes.filter(n => n.localName === "rPr")) {
    for (const property of run.children) {
      if (property.localName === "rFonts") assert.equal(attr(property, "cs"), "Noto Sans");
      else if (property.localName === "szCs") assert.equal(attr(property, "val"), "24");
      else {
        assert.equal(property.localName, "lang");
        for (const attribute of property.attributes) assert.equal(attribute.value, ({val: "en-US", eastAsia: "zh-CN", bidi: "hi-IN"} as Record<string, string>)[attribute.localName]);
      }
    }
  }
  const relationships = parts.has("word/_rels/document.xml.rels") ? [...elements(parseXml(decode(parts.get("word/_rels/document.xml.rels"))))] : [];
  const contentTypes = [...elements(parseXml(decode(parts.get("[Content_Types].xml"))))];
  for (const kind of ["header", "footer"] as const) {
    const expected = sample.stories[kind];
    const refs = nodes.filter(n => n.localName === `${kind}Reference`);
    assert.equal(refs.length, expected ? 1 : 0, `${kind} reference count`);
    if (!expected) {
      assert.ok(![...parts.keys()].some(name => name.startsWith(`word/${kind}`)));
      assert.ok(!relationships.some(r => attr(r, "Type")?.endsWith(`/${kind}`)));
      continue;
    }
    assert.equal(attr(refs[0]!, "type"), "default");
    const relation = relationships.find(r => attr(r, "Id") === attr(refs[0]!, "id"));
    assert.ok(relation, `${kind} relationship`);
    assert.equal(attr(relation, "Type"), `http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}`);
    const path = `word/${attr(relation, "Target")}`;
    assert.ok(contentTypes.some(n => attr(n, "PartName") === `/${path}` && attr(n, "ContentType") === `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`));
    assert.ok(parts.has(path), path);
    const story = parseXml(decode(parts.get(path)));
    assert.equal(story.localName, kind === "footer" ? "ftr" : "hdr");
    assert.deepEqual(story.children.filter(n => n.localName === "p").map(p => [...elements(p)].filter(n => n.localName === "t").map(n => n.text).join("")), expected);
    const storyNodes = [...elements(story)];
    assert.ok(storyNodes.some(n => n.localName === "rFonts" && attr(n, "ascii") === "Calibri"));
    assert.ok(storyNodes.some(n => n.localName === "sz" && attr(n, "val") === "22"));
    const margin = nodes.find(n => n.localName === "pgMar");
    assert.ok(margin);
    assert.equal(attr(margin, kind), "720");
    for (const edge of ["top", "bottom", "left", "right"]) assert.equal(attr(margin, edge), "1440");
  }
}

// One matrix per writer; small smoke checks cover the wrappers that share them.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX footer ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input]]), args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  assert.equal(hash(input), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "file conversion");
    const output = route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx");
    inspect(output, sample);
    assert.deepEqual(input, original);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const route of ["command", "async"] as const) it(`preserves the default footer through the ${route} API`, async () => {
  const sample = cases.find(c => c.name === "footer")!, input = encode(sample.rtf), fs = createMemoryFuseFileSystem();
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"), sample);
    assert.equal(hash(route === "async" ? files.get("/input.rtf")! : await readFuseFile(fs, "/input.rtf")), sample.inputSHA256);
  } finally {await fs.destroy();}
});

for (const route of ["file", "sync"] as const) it(`keeps the header and tab settings intact when adding a footer (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), outputs: Map<string, Uint8Array>[] = [];
  try {
    for (const name of ["header", "both"]) {
      const input = encode(cases.find(c => c.name === name)!.rtf.replace("FIRST.", "FIRST.\\tab END."));
      const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
      await writeFuseFile(fs, "/input.rtf", input);
      assert.equal((route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
      outputs.push(readZipArchiveEntries(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")));
    }
    const [header, both] = outputs;
    assert.deepEqual(both!.get("word/header1.xml"), header!.get("word/header1.xml"));
    assert.deepEqual(both!.get("word/settings.xml"), header!.get("word/settings.xml"));
    assert.ok(both!.has("word/footer1.xml"));
    const relationships = parseXml(decode(both!.get("word/_rels/document.xml.rels"))).children;
    assert.equal(new Set(relationships.map(r => attr(r, "Id"))).size, relationships.length);
    for (const kind of ["header", "footer", "settings"]) assert.equal(relationships.filter(r => attr(r, "Type")?.endsWith(`/${kind}`)).length, 1);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`retains bounded IO and atomic footer output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const sample = cases.find(c => c.name === "footer")!, input = encode(sample.rtf), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serialized = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("<w:ftr")) {
      serialized = true;
      if (mode === "cancel serialization") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
    const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}
    });
    if (mode === "success") {assert.equal((await execution).exitCode, 0); inspect(await readFuseFile(backing, "/input.docx"), sample);}
    else {await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure); assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);}
    assert.equal(serialized, mode !== "input limit");
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
