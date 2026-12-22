import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {readFileSync} from "node:fs";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/rtf-odt-ruby/expected.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const fixture = (name: string): Uint8Array => new Uint8Array(readFileSync(new URL(`./fixtures/rtf-docx-ruby/${name}.rtf`, import.meta.url)));
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const named = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const style = (name: string | undefined, nodes: XmlElement[]) => {
    assert.ok(name, "ruby and annotation must have style bindings");
    const found = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === name);
    assert.ok(found, `missing style ${name}`);
    return found;
  };
  return {
    rubies: content.filter(node => node.name === "text:ruby").map(ruby => {
      assert.deepEqual(ruby.children.map(node => node.name), ["text:ruby-base", "text:ruby-text"]);
      const [base, annotation] = ruby.children;
      assert.equal(annotation!.children.length, 0, "annotation is editable literal text");
      const rubyStyle = style(attr(ruby, "text:style-name"), content);
      assert.equal(attr(rubyStyle, "style:family"), "ruby");
      const annotationStyle = style(attr(annotation!, "text:style-name"), named);
      assert.equal(attr(annotationStyle, "style:family"), "text");
      return {base: text(base!), annotation: text(annotation!),
        alignment: attr(rubyStyle.children[0]!, "style:ruby-align"), position: attr(rubyStyle.children[0]!, "style:ruby-position"),
        size: attr(annotationStyle.children[0]!, "fo:font-size")};
    }),
    paragraphs: content.filter(node => node.name === "text:p").map(text)
  };
}

// Recorded LibreOffice WASM 2.7.2 output, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Keep the original RTF bytes and only the ODT structure needed by this regression.
for (const reference of references) it(`imports editable RTF ruby into ODT: ${reference.name}`, async () => {
  const input = fixture(reference.name), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.rtf", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(inspect(files.get("/source.odt")!), {rubies: reference.rubies, paragraphs: reference.paragraphs});
  assert.deepEqual(files.get("/source.rtf"), original);
});

for (const mode of ["file", "command", "output open", "cancel output open", "pre-abort", "input limit", "output limit"] as const)
it(`keeps RTF ruby ODT output bounded and atomic (${mode})`, async () => {
  const reference = references.find(reference => reference.name === "pair-edited")!;
  const input = fixture(reference.name), saved = encode("previous ODT");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), handles = new Set<unknown>();
  let reached = false, diagnostic = "";
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (args[1]?.access === "write") {
        reached = true;
        if (mode === "output open") throw failure;
        if (mode === "cancel output open") controller.abort(failure);
      }
      const handle = await backing.open(...args); handles.add(handle); return handle;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/source.rtf", input); await writeFuseFile(backing, "/source.odt", saved);
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.rtf"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    if (mode === "pre-abort") controller.abort(failure);
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {}, ...io});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(inspect(await readFuseFile(backing, "/source.odt")), {rubies: reference.rubies, paragraphs: reference.paragraphs});
    } else {
      await assert.rejects(async () => await pending, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/source.odt"), saved);
    }
    assert.equal(reached, mode === "file" || mode === "command" || mode.endsWith("output open"));
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/source.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["source.odt", "source.rtf"]);
  } finally {await backing.destroy();}
});

it("keeps an independently edited annotation separate on ODT reread", async () => {
  const pair = references.find(reference => reference.name === "pair")!;
  const edited = references.find(reference => reference.name === "pair-edited")!;
  assert.equal(decode(fixture(edited.name)), decode(fixture(pair.name)).replace("(hint)", "(read)"));
  const files = new Map([["/source.rtf", fixture(pair.name)]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const parts = readZipArchiveEntries(files.get("/source.odt")!);
  const content = decode(parts.get("content.xml"));
  assert.ok(content.includes(">hint</text:ruby-text>"));
  parts.set("content.xml", encode(content.replace(">hint</text:ruby-text>", ">read</text:ruby-text>")));
  const output = createStoredZipArchive(Object.fromEntries(parts));
  assert.deepEqual(inspect(output), {rubies: edited.rubies, paragraphs: edited.paragraphs});
  files.set("/edited.odt", output);
  const reread = await runSofficeCli(["--convert-to", "docx", "/edited.odt"], files);
  assert.equal(reread.exitCode, 0, reread.stderr);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(files.get("/edited.docx")!).get("word/document.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.localName === "ruby").map(ruby => ({
    base: text(ruby.children.find(node => node.localName === "rubyBase")!),
    annotation: text(ruby.children.find(node => node.localName === "rt")!)
  })), [{base: "Base", annotation: "read"}, {base: "Other", annotation: "note"}]);
});

it("keeps unrelated field caches and hyperlinks beside ruby", async () => {
  const reference = references.find(reference => reference.name === "minimal-empty")!;
  const input = encode(decode(fixture(reference.name)).replace(" after", String.raw` {\field{\*\fldinst UNKNOWN private instruction}{\fldrslt Cache}} {\field{\*\fldinst HYPERLINK "https://example.test/"}{\fldrslt Link}} after`));
  const files = new Map([["/source.rtf", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/source.odt")!;
  assert.deepEqual(inspect(output), {rubies: reference.rubies, paragraphs: ["Before Basehint Cache Link after"]});
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  assert.deepEqual(nodes.filter(node => node.name === "text:a").map(node => [attr(node, "xlink:href"), text(node)]), [["https://example.test/", "Link"]]);
  assert.deepEqual(files.get("/source.rtf"), input);
});
