import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import recorded from "./fixtures/rtf-section-landscape.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const words = (text: string) => text.trim().split(/\s+/u).join(" ");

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

function geometry(bytes: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(bytes);
  const xml = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))];
  if (format === "docx") {
    const sections = xml("word/document.xml").filter(n => n.name === "w:sectPr");
    return (sections.length ? sections : [undefined]).map(section => {
      const size = section?.children.find(n => n.name === "w:pgSz"), margin = section?.children.find(n => n.name === "w:pgMar");
      return {
        size: [Number(size && attr(size, "w:w") || 12240) / 20, Number(size && attr(size, "w:h") || 15840) / 20],
        orientation: size && attr(size, "w:orient") || "portrait",
        margins: ["left", "right", "top", "bottom"].map(side => Number(margin && attr(margin, `w:${side}`) || 1440) / 20)
      };
    });
  }
  const styles = xml("styles.xml"), content = xml("content.xml");
  const masters = styles.filter(n => n.name === "style:master-page");
  const layouts = content.filter(n => n.name === "text:p").flatMap(paragraph => {
    const style = content.find(n => n.name === "style:style" && attr(n, "style:name") === attr(paragraph, "text:style-name"));
    const masterName = style && attr(style, "style:master-page-name");
    if (!masterName) return [];
    const master = masters.find(n => attr(n, "style:name") === masterName)!;
    return [styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === attr(master, "style:page-layout-name"))!];
  });
  layouts.unshift(styles.find(n => n.name === "style:page-layout")!);
  return layouts.map(layout => {
    const props = layout?.children.find(n => n.name === "style:page-layout-properties");
    return {
      size: props ? [odtLength(attr(props, "fo:page-width")), odtLength(attr(props, "fo:page-height"))] : [612, 792],
      orientation: props && attr(props, "style:print-orientation") || "portrait",
      margins: ["left", "right", "top", "bottom"].map(side => props ? odtLength(attr(props, `fo:margin-${side}`) ?? attr(props, "fo:margin")) : 72 * 2 / 2.54)
    };
  });
}

// Compact recorded WASM cases cover both renderers without a live oracle.
for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`retains recorded section orientation and explicit axes: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const output = await convert(input, route, sample.format), sections = geometry(output, sample.format);
  assert.deepEqual(sections.map(s => s.orientation), sample.orientations);
  assert.deepEqual(sections.map(s => s.size), sample.pages.map(p => p.size));
  for (const section of sections) for (const margin of section.margins) assert.ok(Math.abs(margin - sample.margin) < 0.01);
  const pdf = PdfDocument.load(await convert(input, route, "pdf"));
  assert.equal(pdf.pageCount, sample.pages.length);
  for (const [index, expected] of sample.pages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([page.width, page.height], expected.size);
    assert.equal(words(page.extractText()), words(expected.text));
  }
});

for (const route of ["file", "sync"] as const)
for (const format of ["docx", "odt"])
if (route !== "sync" || format !== "odt")
it(`exposes orientation through the ${route} ${format} wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === `${format}-sections-landscape`)!;
  assert.deepEqual(geometry(await convert(encode(sample.rtf), route, format), format).map(s => s.orientation), sample.orientations);
});

for (const route of ["command", "async"] as const)
for (const format of ["docx", "odt"])
for (const [controls, expected] of [
  [String.raw`\lndscpsxn\plain\pard First\par\sect Second\par\sect\sectd Third`, ["landscape", "landscape", "portrait"]],
  [String.raw`\landscape\sectd First\par\sect\lndscpsxn Second\par\sect\sectd Third`, ["landscape", "landscape", "landscape"]],
  [String.raw`{\*\unknown\landscape\lndscpsxn} First\par\sect\sectd Second`, ["portrait", "portrait"]],
  [String.raw`\pgwsxn15840\pghsxn12240 First`, ["portrait"]]
] as const)
it(`keeps orientation lifetime independent of dimensions and text resets (${route}, ${format}, ${controls})`, async () => {
  const output = await convert(encode(String.raw`{\rtf1${controls}}`), route, format);
  assert.deepEqual(geometry(output, format).map(s => s.orientation), expected);
});

for (const route of ["command", "sync"] as const)
it(`leaves PDF painting unchanged when only the landscape flag changes (${route})`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-landscape-flag")!;
  const flagged = PdfDocument.load(await convert(encode(sample.rtf), route, "pdf"));
  const plain = PdfDocument.load(await convert(encode(sample.rtf.replace("\\lndscpsxn", "")), route, "pdf"));
  assert.deepEqual(flagged.getPage(0).evaluateDisplayList(), plain.getPage(0).evaluateDisplayList());
});
