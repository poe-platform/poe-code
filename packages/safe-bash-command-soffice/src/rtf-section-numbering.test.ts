import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-section-numbering.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(buffered ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    return buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function formats(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes);
  const xml = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))];
  if (format === "docx") {
    const sections = xml("word/document.xml").filter(n => n.name === "w:sectPr");
    return (sections.length ? sections : [undefined]).map(section => {
      const numbering = section?.children.find(n => n.name === "w:pgNumType");
      return numbering && attr(numbering, "w:fmt") || "decimal";
    });
  }
  const styles = xml("styles.xml"), content = xml("content.xml");
  const masters = styles.filter(n => n.name === "style:master-page");
  if (!masters.length) return ["1"];
  let masterName = attr(masters[0]!, "style:name");
  return content.filter(n => n.name === "text:p").map(paragraph => {
    const styleName = attr(paragraph, "text:style-name");
    const style = [...content, ...styles].find(n => n.name === "style:style" && attr(n, "style:name") === styleName);
    masterName = style && attr(style, "style:master-page-name") || masterName;
    const master = masters.find(n => attr(n, "style:name") === masterName)!;
    const layout = styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === attr(master, "style:page-layout-name"))!;
    const props = layout.children.find(n => n.name === "style:page-layout-properties")!;
    const format = attr(props, "style:num-format") ?? "1";
    if (format === "A" || format === "a") assert.equal(attr(props, "style:num-letter-sync"), "true");
    return format;
  });
}

function pageText(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes);
  return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs.map(g => g.unicode).join(""));
}

for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`retains recorded RTF section numbering: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const numbering = formats(await convert(input, route, sample.format), sample.format);
  assert.ok(numbering.length);
  assert.ok(numbering.every(format => format === sample.numberFormat), JSON.stringify(numbering));
  assert.deepEqual(pageText(await convert(input, route, "pdf")), sample.pages);
});

for (const route of ["file", "sync"] as const)
it(`exposes section numbering through the ${route} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-upper-roman")!;
  assert.deepEqual(formats(await convert(encode(sample.rtf), route, "docx"), "docx"), ["upperRoman"]);
  assert.deepEqual(pageText(await convert(encode(sample.rtf), route, "pdf")), sample.pages);
});

const page = String.raw`{\field{\*\fldinst PAGE}{\fldrslt 99}}`;
const total = String.raw`{\field{\*\fldinst NUMPAGES}{\fldrslt 99}}`;
for (const route of ["command", "async"] as const) {
  it(`retains section numbering across text resets and resets at sectd (${route})`, async () => {
    const input = encode(String.raw`{\rtf1\pgnucrm\plain\pard ${page}/${total}\par\sect ${page}/${total}\par\sect\sectd ${page}/${total}\par}`);
    assert.deepEqual(pageText(await convert(input, route, "pdf")), ["I/III", "II/III", "3/3"]);
    assert.deepEqual(formats(await convert(input, route, "docx"), "docx"), ["upperRoman", "upperRoman", "decimal"]);
    assert.deepEqual(formats(await convert(input, route, "odt"), "odt"), ["I", "I", "1"]);
  });

  it(`preserves starts, explicit field caches, literal text and hidden destinations (${route})`, async () => {
    const input = encode(String.raw`{\rtf1\pgnucrm\pgnstarts5{\*\unknown\pgnlcltr\sectd}Literal 99: ${page}/${total}; {\field{\*\fldinst PAGE \\* Arabic}{\fldrslt 5}}\page ${page}/${total}}`);
    assert.deepEqual(pageText(await convert(input, route, "pdf")), ["Literal 99: V/II; 5", "VI/II"]);
  });

  it(`formats repeating header and footer totals with the current section (${route})`, async () => {
    const input = encode(String.raw`{\rtf1\pgnlcltr{\header Header ${page}/${total}\par}{\footer Footer ${page}/${total}\par}First\par\sect Second\par\sect\sectd Third\par}`);
    const pages = pageText(await convert(input, route, "pdf"));
    assert.equal(pages.length, 3);
    for (const [index, number] of ["a/c", "b/c", "3/3"].entries()) {
      assert.ok(pages[index]!.includes(`Header ${number}`), pages[index]);
      assert.ok(pages[index]!.includes(`Footer ${number}`), pages[index]);
    }
  });
}

it("isolates section numbering across repeated retained inputs", async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/roman.rtf", encode(String.raw`{\rtf1\pgnucrm ${page}/${total}}`));
    await writeFuseFile(fs, "/decimal.rtf", encode(String.raw`{\rtf1 ${page}/${total}}`));
    const result = await runSofficeFileCli(["--convert-to", "pdf", "/roman.rtf", "/decimal.rtf", "/roman.rtf"], {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(pageText(await readFuseFile(fs, "/roman.pdf")), ["I/I"]);
    assert.deepEqual(pageText(await readFuseFile(fs, "/decimal.pdf")), ["1/1"]);
  } finally {await fs.destroy();}
});

