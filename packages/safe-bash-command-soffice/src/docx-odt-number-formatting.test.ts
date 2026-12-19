import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");}

function document(property: "b" | "i", format = "decimal", setting?: boolean, cell = false) {
  const w = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  // Adjacent items share a list rule but have all, first, last, or no formatted runs.
  const paragraphs = [[true, true], [true, false], [false, true], [false, false]].map((runs, index) =>
    `<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>${runs.map((enabled, run) => `<w:r><w:rPr>${enabled ? `<w:${property}/>` : ""}</w:rPr><w:t>${run ? "Last" : "First"}${index + 1}</w:t></w:r>`).join("")}</w:p>`).join("");
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="${w}"><w:body>${cell ? `<w:tbl><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>${paragraphs}</w:tc></w:tr></w:tbl>` : paragraphs}</w:body></w:document>`),
    "word/numbering.xml": encode(`<w:numbering xmlns:w="${w}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="27"/><w:numFmt w:val="${format}"/><w:lvlText w:val="${format === "bullet" ? "•" : "%1."}"/><w:rPr>${setting === undefined ? "" : `<w:${property} w:val="${Number(setting)}"/>`}</w:rPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`)
  });
}

function verify(output: Uint8Array, property: "b" | "i", format = "decimal", setting?: boolean) {
  const parts = readZipArchiveEntries(output);
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const level = content.find(node => node.localName === `list-level-style-${format === "bullet" ? "bullet" : "number"}`)!;
  assert.ok(level);
  const named = styles.find(node => node.localName === "styles")!.children;
  const marker = named.find(node => attr(node, "name") === attr(level, "style-name"))!;
  assert.equal(attr(marker, "family"), "text");
  // Recorded LibreOffice WASM 2.7.2: only numeric labels inherit uniform
  // inline bold/italic; explicit level on/off overrides all and partial runs.
  const attribute = property === "b" ? "font-weight" : "font-style", enabled = property === "b" ? "bold" : "italic";
  assert.equal(attr(marker.children[0]!, attribute), setting === undefined && format !== "bullet" ? undefined : setting ? enabled : "normal");
  assert.equal(attr(marker.children[0]!, property === "b" ? "font-style" : "font-weight"), format === "bullet" ? "normal" : undefined, "the other property remains independent");
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["First1Last1", "First2Last2", "First3Last3", "First4Last4"]);
  assert.equal(content.filter(node => node.localName === "list-item").length, 4);
  if (format !== "bullet") {
    assert.equal(attr(level, "start-value"), "27");
    assert.deepEqual(content.filter(node => node.localName === "list-item").map(node => attr(node, "start-value")), ["27", undefined, undefined, undefined]);
  }
  const spans = content.filter(node => node.localName === "span").map(span => {
    const style = content.find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"))!;
    assert.ok(!named.some(node => attr(node, "name") === attr(span, "style-name")), "inline styles stay automatic");
    return {value: attr(style.children[0]!, attribute), text: text(span)};
  });
  // Unformatted runs may be plain text or explicit normal spans.
  assert.ok(spans.every(span => span.value === enabled || span.value === "normal"));
  assert.deepEqual(spans.filter(span => span.value === enabled).map(span => span.text), ["First1Last1", "First2", "Last3"]);
  const normalTexts = spans.filter(span => span.value === "normal").map(span => span.text);
  assert.deepEqual(normalTexts, normalTexts.length ? ["Last2", "First3", "First4Last4"] : []);
}

for (const property of ["b", "i"] as const) for (const cell of [false, true]) for (const format of ["decimal", "bullet"]) for (const setting of [undefined, false, true]) it(`retains ${format} ${property} ${String(setting)} in ${cell ? "cell" : "body"} lists`, async () => {
  const input = document(property, format, setting, cell), original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  verify(files.get("/source.odt")!, property, format, setting);
  assert.deepEqual(input, original);
});

for (const property of ["b", "i"] as const) for (const route of ["file", "command"] as const) it(`keeps inherited number ${property} through the ${route} route`, async () => {
  const fs = createMemoryFuseFileSystem(), input = document(property), original = input.slice();
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "odt", "/source.docx"];
    const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0);
    verify(await readFuseFile(fs, "/source.odt"), property);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
