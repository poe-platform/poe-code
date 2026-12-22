import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/docx-odt-section-literal-breaks/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
const attributes = (node: XmlElement) => Object.fromEntries(node.attributes.map(attribute => [attribute.name, attribute.value]));
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function tree(node: XmlElement, changed?: XmlElement, properties?: Record<string, string>): unknown {
  return {name: node.name, attributes: node === changed ? properties : attributes(node), content: node.content.map(part => part.kind === "element" ? tree(part, changed, properties) : part)};
}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  if (node.name === "text:tab") return "\t";
  if (node.name === "text:line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), content = parseXml(decode(parts.get("content.xml")), {retainContent: true});
  const styles = parseXml(decode(parts.get("styles.xml")), {retainContent: true});
  const nodes = [...elements(content), ...elements(styles)];
  const body = nodes.find(node => node.name === "office:text")!;
  const masters = nodes.filter(node => node.name === "style:master-page");
  const blocks = body.children.filter(node => node.name === "text:p" || node.name === "table:table").map(node => {
    const kind = node.name === "text:p" ? "paragraph" : "table";
    const name = attr(node, node.name === "text:p" ? "text:style-name" : "table:style-name");
    const style = nodes.find(node => node.name === "style:style" && attr(node, "style:family") === kind && attr(node, "style:name") === name)!;
    assert.ok(style);
    return {node, style, kind, properties: style.children.find(node => node.name === `style:${kind}-properties`)!};
  });
  return {parts, content, styles, masters, blocks};
}
function unpack(record: {base64: string; sha256: string; parts: Record<string, string>}) {
  const bytes = new Uint8Array(Buffer.from(record.base64, "base64"));
  assert.equal(sha(bytes), record.sha256);
  assert.deepEqual(Object.fromEntries([...readZipArchiveEntries(bytes)].map(([name, value]) => [name, sha(value)])), record.parts);
  return bytes;
}
function check(output: Uint8Array, sample: typeof recorded.cases[number]) {
  const before = inspect(unpack(sample.before)), reference = inspect(unpack(sample.reference)), actual = inspect(output);
  assert.deepEqual(actual.blocks.map(block => [block.node.name, text(block.node)]), reference.blocks.map(block => [block.node.name, text(block.node)]));
  const incoming = actual.blocks.at(-1)!, expectedIncoming = reference.blocks.at(-1)!, priorIncoming = before.blocks.at(-1)!;
  assert.equal(incoming.node.localName, sample.incomingKind);
  const master = attr(incoming.style, "style:master-page-name");
  assert.ok(master, "incoming block owns a section master");
  assert.equal(actual.masters.length, reference.masters.length);
  assert.equal(actual.masters.findIndex(node => attr(node, "style:name") === master), reference.masters.findIndex(node => attr(node, "style:name") === attr(expectedIncoming.style, "style:master-page-name")));
  const properties = attributes(priorIncoming.properties);
  for (const name of ["style:page-number", "fo:break-before"]) {
    const value = attr(expectedIncoming.properties, name);
    assert.equal(attr(incoming.properties, name), value, name);
    if (value === undefined) delete properties[name]; else properties[name] = value;
  }
  assert.equal(properties["style:page-number"], "auto");
  assert.ok([...elements(before.content)].includes(priorIncoming.properties));
  // Only the measured incoming block properties may change. This preserves
  // every paragraph/table, character run, style, font and all other attributes.
  assert.deepEqual(tree(actual.content), tree(before.content, priorIncoming.properties, properties));
  // The writer includes automatic styles in both XML parts.
  const mirroredStyle = [...elements(before.styles)].find(node => node.name === "style:style" && attr(node, "style:name") === attr(priorIncoming.style, "style:name") && attr(node, "style:family") === priorIncoming.kind)!;
  assert.ok(mirroredStyle);
  const mirroredProperties = mirroredStyle.children.find(node => node.name === `style:${priorIncoming.kind}-properties`)!;
  assert.deepEqual(attributes(mirroredProperties), attributes(priorIncoming.properties));
  assert.deepEqual(tree(actual.styles), tree(before.styles, mirroredProperties, properties));
  assert.deepEqual([...actual.parts.keys()].sort(), Object.keys(sample.before.parts).sort());
  for (const [name, hash] of Object.entries(sample.before.parts)) if (name !== "content.xml" && name !== "styles.xml") assert.equal(sha(actual.parts.get(name)!), hash, name);
}

for (const sample of recorded.cases) for (const mode of ["async", "file", "command"] as const) it(`retains qualified ${sample.id} literal break and incoming block ownership (${mode})`, async () => {
  const input = unpack(sample.input), files = new Map([["/source.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--convert-to", "odt", "/source.docx"];
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const result = mode === "async" ? await runSofficeCli(args, files) : mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    check(mode === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"), sample);
    assert.equal(sha(mode === "async" ? files.get("/source.docx")! : await readFuseFile(fs, "/source.docx")), sample.input.sha256);
  } finally {await fs.destroy();}
});
for (const sample of recorded.cases) it(`rejects qualified ${sample.id} sync ODT atomically`, () => {
  const input = unpack(sample.input), saved = new TextEncoder().encode("previous ODT"), files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  const result = runSofficeCliSync(["--convert-to", "odt", "/source.docx"], files);
  assert.deepEqual(result, {exitCode: 1, stdout: "", stderr: "Error: ODT conversion requires the asynchronous runSofficeCli API\n"});
  assert.deepEqual(files, new Map([["/source.docx", input], ["/source.odt", saved]]));
});
for (const mode of ["storage", "cancel storage"] as const) it(`keeps incoming table page-number writes bounded and atomic (${mode})`, async t => {
  const sample = recorded.cases[2]!, input = unpack(sample.input), saved = new TextEncoder().encode("previous ODT");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let diagnostic = "", opened = 0;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('style:table-properties') && decode(bytes).includes('style:page-number="auto"')) {
      if (mode === "storage") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const result = await fs.createAnonymous!(...args); scratch.add(result.fh); opened++; return result;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async read(...args: Parameters<typeof fs.read>) {assert.ok(args[3] <= 16384); return fs.read(...args);},
    async write(...args: Parameters<NonNullable<typeof fs.write>>) {assert.ok(args[3].length <= 16384); return fs.write!(...args);},

  };
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem: backing, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "storage") {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes("conversion failed: storage"));}
    else await assert.rejects(pending, error => error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved); assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    assert.equal(scratch.size, 0); assert.ok(opened > 0);
  } finally {await fs.destroy();}
});
