import assert from "node:assert/strict";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./html-heading-level-cases.json" with {type: "json"};

// These cases also match recorded DOCX declared-style -> ODT rereads by
// @matbee/libreoffice-converter 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Archive SHA-256: 619ea736c89a3c50c4a234a7ace08219f25f7d5522401789fbc12084e0ce1be6.
// Style definitions below match that diagnostic; no typography parity is asserted.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function xmlText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? xmlText(part) : part.kind === "text" ? part.text : "").join("");
}
async function verify(output: Uint8Array, sample: typeof cases[number]) {
  const parts = readZipArchiveEntries(output);
  const document = parseXml(decode(parts.get("word/document.xml")));
  const paragraphs = [...elements(document)].filter(node => node.name === "w:p");
  assert.deepEqual(paragraphs.map(node => ({text: xmlText(node), style: [...elements(node)].find(child => child.name === "w:pStyle")?.attributes.find(a => a.name === "w:val")?.value})),
    sample.paragraphs.map(({text, level}) => ({text, style: level ? `Heading${level}` : undefined})));
  const levels = [...new Set(sample.paragraphs.map(p => p.level).filter(Boolean))].sort();
  if (levels.length) {
    const types = parseXml(decode(parts.get("[Content_Types].xml")));
    assert.equal(types.children.filter(node => attr(node, "PartName") === "/word/styles.xml" && attr(node, "ContentType") === "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml").length, 1);
    const relationships = parseXml(decode(parts.get("word/_rels/document.xml.rels")));
    assert.equal(relationships.children.filter(node => attr(node, "Type") === "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" && attr(node, "Target") === "styles.xml").length, 1);
    const styles = parseXml(decode(parts.get("word/styles.xml")));
    const expected = parseXml('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' + levels.map(level =>
      `<w:style w:type="paragraph" w:styleId="Heading${level}"><w:name w:val="heading ${level}"/><w:pPr><w:outlineLvl w:val="${level - 1}"/></w:pPr></w:style>`).join("") + '</w:styles>');
    assert.deepEqual([...styles.children].sort((a, b) => attr(a, "w:styleId")!.localeCompare(attr(b, "w:styleId")!)), expected.children);
  } else assert.equal(parts.has("word/styles.xml"), false);

  const original = output.slice(), files = new Map([["/input.docx", output]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const odt = readZipArchiveEntries(files.get("/input.odt")!);
  const body = parseXml(decode(odt.get("content.xml")));
  assert.deepEqual([...elements(body)].filter(node => node.name === "text:h" || node.name === "text:p").map(node => ({
    level: Number(attr(node, "text:outline-level") ?? 0), text: xmlText(node)
  })), sample.paragraphs);
  assert.deepEqual(files.get("/input.docx"), original);
}

for (const sample of cases) it(`exports reopenable DOCX heading styles: ${sample.name}`, async () => {
  const input = encode(sample.html), original = input.slice(), files = new Map([["/input.html", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  await verify(files.get("/output/input.docx")!, sample);
  assert.deepEqual(files.get("/input.html"), original);
  assert.deepEqual([...files.keys()].sort(), ["/input.html", "/output/input.docx"]);
});

it("shares a heading definition without changing authored run properties", async () => {
  const sample = {
    name: "repeated styled headings",
    html: '<h2><i style="font-size:30pt;color:#123456">A &amp; B</i></h2><h2>Again.</h2><p>Body.</p>',
    paragraphs: [{level: 2, text: "A & B"}, {level: 2, text: "Again."}, {level: 0, text: "Body."}]
  };
  const files = new Map([["/input.html", encode(sample.html)]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/input.html"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.docx")!;
  await verify(output, sample);
  const document = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")));
  const run = [...elements(document)].find(node => node.name === "w:r")!;
  const properties = run.children.find(node => node.name === "w:rPr")!;
  assert.ok(properties.children.some(node => node.name === "w:i"));
  assert.equal(attr(properties.children.find(node => node.name === "w:sz")!, "w:val"), "60");
  assert.equal(attr(properties.children.find(node => node.name === "w:color")!, "w:val"), "123456");
});

for (const route of ["sync", "file", "command"] as const) it(`exports DOCX heading styles through ${route}`, async () => {
  const sample = cases.at(-1)!, input = encode(sample.html), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "/input.htm"];
  if (route === "sync") {
    const files = new Map([["/input.htm", input]]), result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    await verify(files.get("/input.docx")!, sample);
    assert.deepEqual(files.get("/input.htm"), original);
    return;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.htm", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0);
    await verify(await readFuseFile(fs, "/input.docx"), sample);
    assert.deepEqual(await readFuseFile(fs, "/input.htm"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.htm"]);
  } finally {await fs.destroy();}
});
