import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output);
  const styles = [...elements(parseXml(decode(parts.get("styles.xml")), {retainContent: true}))];
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const runs = (nodes: XmlElement[]) => nodes.filter(node => node.localName === "span" && !node.children.some(child => child.localName === "span") && text(node)).map(span => {
    const style = [...styles, ...content].find(node => node.localName === "style" && attr(node, "name") === attr(span, "style-name"));
    assert.ok(style);
    const properties = style.children.find(node => node.localName === "text-properties");
    assert.ok(properties);
    return {text: text(span), family: attr(properties, "font-family"), size: attr(properties, "font-size"), underline: attr(properties, "text-underline-style"), strike: attr(properties, "text-line-through-style"), italic: attr(properties, "font-style"), bold: attr(properties, "font-weight"), color: attr(properties, "color")};
  });
  return {styles, content, runs};
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM reread of these inputs:
// Courier New header/footer reopen as LiberationMono at 11pt; size fixtures at 18pt.
for (const property of ["font", "size"] as const) for (const kind of ["header", "footer"] as const) it(`preserves supplied ${kind} ${property} in ODT`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-story-${property}/${kind}.docx`, import.meta.url)));
  const original = input.slice(), files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  const {styles, content, runs} = inspect(files.get("/source.odt")!);
  const story = styles.find(node => node.localName === kind)!;
  assert.equal(story.children.filter(node => node.localName === "p").length, 1);
  assert.deepEqual(runs([...elements(story)]).map(run => [run.text, property === "font" ? run.family : run.size]), [["Story Ab12", property === "font" ? "Courier New" : "18pt"]]);
  assert.equal(content.filter(node => node.localName === "p").map(text).join(""), "BODY marker");
});

const cases = [
  ["Plain", "", undefined, undefined],
  ["Mono", '<w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/>', "Courier New", undefined],
  ["Sans", '<w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>', "Arial", undefined],
  ["Serif", '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>', "Times New Roman", undefined],
  ["Inherited", '<w:rStyle w:val="Mono"/>', "Courier New", undefined],
  ["Reset", '<w:rStyle w:val="Mono"/><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/>', "Arial", undefined],
  ["Large", '<w:sz w:val="36"/>', undefined, "18pt"],
  ["Normal", '<w:sz w:val="22"/>', undefined, "11pt"],
  ["Small", '<w:sz w:val="17"/>', undefined, "8.5pt"],
  ["InheritedSize", '<w:rStyle w:val="Large"/>', undefined, "18pt"],
  ["ResetSize", '<w:rStyle w:val="Large"/><w:sz w:val="22"/>', undefined, "11pt"],
  ["After", "", undefined, undefined]
] as const;
function mixedInput() {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = `<w:p>${cases.map(([text, properties]) => `<w:r><w:rPr><w:b/><w:i/><w:u w:val="single"/><w:strike/><w:color w:val="123456"/>${properties}</w:rPr><w:t>${text}</w:t></w:r>`).join("")}</w:p>`;
  const fields = '<w:p><w:fldSimple w:instr="PAGE"><w:r><w:t>99</w:t></w:r></w:fldSimple><w:fldSimple w:instr="NUMPAGES"><w:r><w:t>99</w:t></w:r></w:fldSimple></w:p>';
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:p><w:r><w:rPr><w:i/><w:b/><w:color w:val="654321"/></w:rPr><w:t>Body</w:t></w:r></w:p><w:sectPr><w:headerReference w:type="default" r:id="header"/><w:footerReference w:type="default" r:id="footer"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:style w:type="character" w:styleId="Mono"><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/></w:rPr></w:style><w:style w:type="character" w:styleId="Large"><w:rPr><w:sz w:val="36"/></w:rPr></w:style></w:styles>`),
    "word/_rels/document.xml.rels": encode(`<Relationships>${["header", "footer"].map(kind => `<Relationship Id="${kind}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${kind}" Target="${kind}.xml"/>`).join("")}</Relationships>`),
    "word/header.xml": encode(`<w:hdr ${ns}>${paragraph}${fields}</w:hdr>`),
    "word/footer.xml": encode(`<w:ftr ${ns}>${paragraph}${fields}</w:ftr>`)
  });
}

for (const route of ["async", "file", "command"] as const) it(`preserves mixed header/footer fonts, sizes and fields through ${route}`, async () => {
  const input = mixedInput(), original = input.slice(), fs = createMemoryFuseFileSystem();
  let chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) =>
      target.publish!(parent, name, (async function* () {for await (const bytes of source) {chunks++; assert.ok(bytes.length <= 16384); yield bytes;}})(), options);
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    const args = ["--headless", "--convert-to", "odt:writer8", "/source.docx"];
    let output: Uint8Array;
    if (route === "async") {
      const files = new Map([["/source.docx", input]]);
      const result = await runSofficeCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      output = files.get("/source.odt")!;
    } else {
      await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
      const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem, stdout, stderr}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
      });
      assert.equal(result.exitCode, 0);
      assert.ok(chunks);
      assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
      output = await readFuseFile(fs, "/source.odt");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
    }
    assert.deepEqual(input, original);
    const {styles, content, runs} = inspect(output);
    for (const kind of ["header", "footer"]) {
      const story = [...elements(styles.find(node => node.localName === kind)!)];
      const paragraphs = story.filter(node => node.localName === "p");
      assert.deepEqual(runs([...elements(paragraphs[0]!)]).flatMap(run => Array.from(run.text, character => ({...run, text: character}))),
        cases.flatMap(([text, , family, size]) => Array.from(text, character => ({text: character, family, size, underline: "solid", strike: "solid", italic: "italic", bold: "bold", color: "#123456"}))));
      assert.deepEqual(runs([...elements(paragraphs[1]!)]), ["1", "1"].map(text => ({text, family: undefined, size: undefined, underline: "none", strike: "none", italic: "normal", bold: undefined, color: undefined})));
      assert.deepEqual(story.filter(node => node.localName === "p").map(text), [cases.map(([text]) => text).join(""), "11"]);
      assert.equal(story.filter(node => node.localName === "page-number").length, 1);
      assert.equal(story.filter(node => node.localName === "page-count").length, 1);
    }
    assert.deepEqual(runs(content), [{text: "Body", family: undefined, size: undefined, underline: undefined, strike: "none", italic: "italic", bold: "bold", color: "#654321"}]);
  } finally {await fs.destroy();}
});

for (const mode of ["input limit", "output limit", "cancel"] as const) it(`keeps font story source and output sentinel on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = mixedInput(), saved = encode("previous");
  try {
    await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "publish" && mode === "cancel") return async (...args: Parameters<NonNullable<typeof fs.publish>>) => {controller.abort(failure); return target.publish!(...args);};
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
  } finally {await fs.destroy();}
});
