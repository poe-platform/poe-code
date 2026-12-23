import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {odtLength} from "./odt-length.js";
import recorded from "./fixtures/rtf-section-size.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
const words = (text: string) => text.trim().split(/\s+/u).join(" ");
function paragraphText(node: XmlElement): string {
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(c => c.kind === "text" ? c.text : c.kind === "element" ? paragraphText(c) : "").join("");
}

async function convert(input: Uint8Array, route: "command" | "file" | "async" | "sync", format: string, extension = "rtf") {
  const fs = createMemoryFuseFileSystem(), path = `/input.${extension}`, original = input.slice(), files = new Map([[path, input]]);
  const args = ["--headless", "--convert-to", format, path];
  try {
    await writeFuseFile(fs, path, input);
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(buffered ? files.get(path) : await readFuseFile(fs, path), original);
    return buffered ? files.get(`/input.${format}`)! : await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}

function checkPdf(bytes: Uint8Array, pages: {size: number[]; text: string}[]) {
  const pdf = PdfDocument.load(bytes);
  assert.equal(pdf.pageCount, pages.length);
  for (const [index, expected] of pages.entries()) {
    const page = pdf.getPage(index);
    assert.deepEqual([page.width, page.height], expected.size);
    assert.equal(words(page.extractText()), words(expected.text));
  }
}

// Compact recorded WASM outputs exercise each distinct PDF renderer; no live oracle.
for (const route of ["command", "sync"] as const)
for (const sample of recorded.cases)
it(`matches recorded section-local RTF page sizes: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  checkPdf(await convert(input, route, "pdf"), sample.pages);
});

for (const route of ["command", "async"] as const)
for (const sample of recorded.cases)
it(`retains section-local RTF geometry in ${sample.format}: ${sample.name} (${route})`, async () => {
  const output = await convert(encode(sample.rtf), route, sample.format), parts = readZipArchiveEntries(output);
  const xml = (name: string) => [...elements(parseXml(new TextDecoder().decode(parts.get(name)), {retainContent: true}))];
  const expected = sample.name.endsWith("sections-size") ? sample.pages.map(p => p.size) : [sample.pages[0]!.size];
  if (sample.format === "docx") {
    const sections = xml("word/document.xml").filter(n => n.name === "w:sectPr");
    const geometry = sections.map(section => {
      const size = section.children.find(n => n.name === "w:pgSz"), margin = section.children.find(n => n.name === "w:pgMar");
      for (const side of ["left", "right", "top", "bottom"]) assert.equal(Number(margin && attr(margin, `w:${side}`) || 1440) / 20, sample.margin);
      return [Number(size && attr(size, "w:w") || 12240) / 20, Number(size && attr(size, "w:h") || 15840) / 20];
    });
    assert.deepEqual(geometry.length ? geometry : [[612, 792]], expected);
  } else {
    const styles = xml("styles.xml"), content = xml("content.xml");
    const paragraphs = content.filter(n => n.name === "text:p");
    assert.equal(words(paragraphs.map(paragraphText).join(" ")), words(sample.pages.map(p => p.text).join(" ")));
    const masters = styles.filter(n => n.name === "style:master-page");
    const selected = paragraphs.flatMap(paragraph => {
      const style = content.find(n => n.name === "style:style" && attr(n, "style:name") === attr(paragraph, "text:style-name"));
      return style && attr(style, "style:master-page-name") ? [style] : [];
    });
    const layouts = selected.map(style => {
      const master = masters.find(n => attr(n, "style:name") === attr(style, "style:master-page-name"))!;
      return styles.find(n => n.name === "style:page-layout" && attr(n, "style:name") === attr(master, "style:page-layout-name"))!;
    });
    layouts.unshift(styles.find(n => n.name === "style:page-layout")!);
    const geometry = layouts.map(layout => {
      if (!layout) return [612, 792];
      const props = layout.children.find(n => n.name === "style:page-layout-properties")!;
      for (const side of ["left", "right", "top", "bottom"]) assert.ok(Math.abs(odtLength(attr(props, `fo:margin-${side}`) ?? attr(props, "fo:margin")) - sample.margin) < 0.01);
      return [odtLength(attr(props, "fo:page-width")), odtLength(attr(props, "fo:page-height"))];
    });
    assert.deepEqual(geometry, expected);
  }
  // The ODT reader currently applies only the first master page's dimensions.
  // Multi-section ODT geometry is checked through its selected layouts above.
  if (sample.format === "docx" || expected.length === 1)
    checkPdf(await convert(output, "command", "pdf", sample.format), sample.pages);
});

for (const route of ["file", "async"] as const)
it(`exposes section-local dimensions through the ${route} PDF wrapper`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-sections-size")!;
  checkPdf(await convert(encode(sample.rtf), route, "pdf"), sample.pages);
});

for (const route of ["command", "sync"] as const)
for (const [controls, sizes] of [
  [String.raw`\paperw10080\paperh14400\sectd\pgwsxn8640\pghsxn7200 First\par\sect Second\par\sect\sectd Third`, [[432, 360], [432, 360], [504, 720]]],
  [String.raw`\paperw10080\paperh14400\pgwsxn8640\pghsxn7200\paperw10800 First\par\sect\sectd Second`, [[540, 360], [540, 720]]],
  [String.raw`\paperw10080\paperh14400\pgwsxn8640\pghsxn7200\paperh10800 First\par\sect\sectd Second`, [[432, 540], [504, 540]]],
  [String.raw`\pgwsxn8640\pghsxn7200\plain\pard First\page Second`, [[432, 360], [432, 360]]],
  [String.raw`\pgwsxn8640\pghsxn7200{\*\unknown\pgwsxn0\pghsxn0\sectd} First`, [[432, 360]]],
  [String.raw`\pgwsxn8640\pghsxn7200`, [[432, 360]]]
] as const)
it(`keeps document defaults and section size lifetimes separate (${route}, ${controls})`, async () => {
  const pdf = PdfDocument.load(await convert(encode(String.raw`{\rtf1${controls}}`), route, "pdf"));
  assert.deepEqual(Array.from({length: pdf.pageCount}, (_, index) => {
    const page = pdf.getPage(index); return [page.width, page.height];
  }), sizes);
});

for (const format of ["pdf", "docx", "odt"])
for (const failure of ["output limit", "cancel", "output failure"] as const)
it(`keeps section-sized ${format} output atomic and releases scratch storage on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(failure);
  t.after(() => backing.destroy());
  const input = encode(recorded.cases.find(c => c.name === "docx-sections-size")!.rtf), saved = encode("previous output"), scratch = new Set<unknown>();
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {
      if (format === "odt" && failure === "output failure" && args[1]?.access === "write") throw reason;
      const handle = await backing.open(...args); scratch.add(handle); return handle;
    },
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= (format === "odt" ? 65536 : 16384)); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "output failure") throw reason; return backing.publish!(...args);}
  };
  const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 1}} : {});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", format, "/input.rtf"]), signal: controller.signal, stdin: toByteSource(""), stderr: sinks.stderr,
    stdout: {async write() {if (failure === "cancel") controller.abort(reason);}}
  }), failure === "output limit" ? {message: "Output byte limit exceeded"} : reason);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
  assert.equal(scratch.size, 0);
});
