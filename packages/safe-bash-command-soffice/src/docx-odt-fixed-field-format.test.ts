import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-odt-fixed-field-format/wasm.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array, reference: typeof references[number]) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  const fields = nodes.filter(node => node.name === `text:${reference.field}`);
  assert.equal(fields.length, 1);
  const field = fields[0]!;
  assert.equal(attr(field, "text:fixed"), "true");
  assert.equal(field.children.length, 0, "fixed caches must contain only literal character data");
  assert.equal(text(field), "Red Blue");
  assert.equal(text(nodes.find(node => node.name === "office:text")!), "Before Red Blue After");
  const span = nodes.find(node => node.name === "text:span" && node.children.includes(field))!;
  const style = nodes.find(node => node.name === "style:style" && attr(node, "style:name") === attr(span, "text:style-name"))!;
  const properties = style.children.find(node => node.name === "style:text-properties")!;
  for (const key of ["color", "font-weight", "font-style"] as const)
    assert.equal((attr(properties, `fo:${key}`) ?? (key === "color" ? "#000000" : "normal")).toLowerCase(), reference[key], key);
}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-fixed-field-format/${name}.docx`, import.meta.url)));

// Recorded Matbee LibreOffice WASM 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Simple fields close on the final
// cached run; complex fields close on fldChar end, even when it has no rPr.
for (const reference of references) it(`uses fixed-field closure formatting: ${reference.name}`, async () => {
  const input = fixture(reference.name), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.deepEqual(files.get("/source.docx"), original);
  inspect(files.get("/source.odt")!, reference);
});

for (const mode of ["file", "command"] as const) it(`retains closing marker formatting through ${mode}`, async () => {
  const reference = references.find(reference => reference.name === "editor-complex-end-green")!;
  const input = fixture(reference.name), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = mode === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    inspect(await readFuseFile(fs, "/source.odt"), reference);
  } finally {await fs.destroy();}
});
