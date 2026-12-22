import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-odt-citation/expected.json" with {type: "json"};

const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return {
    fields: nodes.filter(node => node.name === "text:bibliography-mark").map(field => ({
      attributes: Object.fromEntries(field.attributes.map(attribute => [attribute.name.slice(5), attribute.value])), cache: text(field)
    })),
    paragraphs: nodes.filter(node => node.name === "text:p").map(text)
  };
}

// Recorded LibreOffice WASM 2.7.2 outputs, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Inputs are genuine RTF exports; expectations retain only citation identity and visible text.
for (const reference of references) it(`imports RTF citations as ODT bibliography marks: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-citation/${reference.name}.rtf`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "odt", "--outdir", "/output", "/source.rtf"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(diagnostic, "");
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    assert.deepEqual(inspect(await readFuseFile(fs, "/output/source.odt")), {fields: reference.fields, paragraphs: reference.paragraphs});
  } finally {await fs.destroy();}
});

for (const api of ["bytes", "file"]) it(`retains separate citations and plain controls through the ${api} API`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    for (const name of ["docx-book", "odt-two-citations", "docx-plain"]) {
      const reference = references.find(reference => reference.name === name)!;
      const input = new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-citation/${name}.rtf`, import.meta.url)));
      const files = new Map([["/source.rtf", input]]);
      let diagnostic = "";
      await writeFuseFile(fs, "/source.rtf", input);
      const args = ["--headless", "--convert-to", "odt", "/source.rtf"];
      const result = api === "bytes" ? await runSofficeCli(args, files) : await runSofficeFileCli(args, {filesystem: fs,
        stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
      const output = api === "bytes" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt");
      assert.deepEqual(inspect(output), {fields: reference.fields, paragraphs: reference.paragraphs});
      assert.deepEqual(files.get("/source.rtf"), input);
      assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    }
  } finally {await fs.destroy();}
});

it("keeps escaped split caches and repeated citation identities separate", async () => {
  const cache = "a".repeat(16383) + "🚀 & <notes>  ";
  const input = new TextEncoder().encode(String.raw`{\rtf1 BEFORE {\field{\*\fldinst  CITATION "R&D" }{\fldrslt {\b ${"a".repeat(16383)}}\u-10179?\u-8576? & <notes>  }}{\field{\*\fldinst  CITATION "R&D" }{\fldrslt Other}} AFTER.}`);
  const files = new Map([["/source.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), {
    fields: [cache, "Other"].map(cache => ({attributes: {identifier: ' CITATION "R&D" ', "bibliography-type": "article", title: cache}, cache})),
    paragraphs: [`BEFORE ${cache}Other AFTER.`]
  });
});

for (const cancel of [false, true]) it(`keeps RTF citation output atomic on ${cancel ? "cancellation" : "write failure"}`, async t => {
  const {PagedStorage} = await import("@poe-code/safe-fs/storage");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("citation write failed");
  const input = new Uint8Array(readFileSync(new URL("./fixtures/rtf-docx-citation/docx-book.rtf", import.meta.url)));
  const saved = new TextEncoder().encode("previous ODT"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: InstanceType<typeof PagedStorage>, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<text:bibliography-mark")) {
      reached = true;
      if (cancel) controller.abort(failure);
      else throw failure;
    }
    return write.call(this, position, bytes);
  });
  const tracked = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    await writeFuseFile(fs, "/source.odt", saved);
    const pending = runSofficeFileCli(["--convert-to", "odt", "/source.rtf"], {filesystem: tracked, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (cancel) await assert.rejects(pending, error => error === failure);
    else {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure.message), diagnostic);
    }
    assert.ok(reached);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.equal(scratch.size, 0);
  } finally {await fs.destroy();}
});
