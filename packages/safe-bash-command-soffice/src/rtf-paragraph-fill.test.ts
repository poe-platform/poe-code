import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-paragraph-fill-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. CBPAT 0 leaves the fill unchanged.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const routes = ["sync", "async", "command", "file"] as const;
async function convert(source: string, format: string, route: typeof routes[number]) {
  const input = encode(source), original = input.slice(), args = ["--headless", "--convert-to", format, "/source.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/source.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/source.rtf"), original);
    return files.get(`/source.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/source.rtf", input);
    let diagnostic = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`source.${format}`, "source.rtf"].sort());
    return await readFuseFile(fs, `/source.${format}`);
  } finally {await fs.destroy();}
}
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const text = (n: XmlElement): string => n.name === "text:s" ? " ".repeat(Number(attr(n, "text:c") ?? 1)) : n.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => {
    const props = format === "docx" ? n.children.find(c => c.name === "w:pPr") : styles.get(attr(n, "text:style-name"))?.children.find(c => c.name === "style:paragraph-properties");
    const shd = props?.children.find(c => c.name === "w:shd");
    const fill = format === "docx" ? shd && attr(shd, "w:fill") : props && attr(props, "fo:background-color");
    return {text: format === "docx" ? [...elements(n)].filter(c => c.name === "w:t").map(text).join("") : text(n), fill: fill && fill !== "auto" && fill !== "transparent" ? `#${fill.replace("#", "").toLowerCase()}` : null};
  });
}
for (const sample of cases) for (const route of (sample.format === "odt" ? ["async"] as const : ["sync", "command"] as const)) it(`retains recorded RTF paragraph shading ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, route), sample.format), sample.paragraphs);
});
for (const route of routes) it(`paints full-width RTF paragraph shading without moving text (${route})`, async () => {
  const sample = cases.find(c => c.name === "docx-paragraph-fill")!;
  const marked = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  const plain = PdfDocument.load(await convert(sample.rtf.replace(String.raw`\cbpat1`, ""), "pdf", route)).getPage(0).evaluateDisplayList();
  assert.deepEqual(marked.glyphs, plain.glyphs);
  assert.equal(marked.glyphs.map(g => g.unicode).join(""), sample.paragraphs.map(p => p.text).join(""));
  assert.equal(marked.paths.length, 1);
  const color = marked.paths[0]!.fillColor!;
  assert.equal(color.r, 1);
  assert.ok(Math.abs(color.g - 220 / 255) < 0.00001 && Math.abs(color.b - 180 / 255) < 0.00001);
  const points = marked.paths[0]!.segments.flatMap(s => s.kind === "rect" ? [s.x, s.x + s.width] : s.kind === "move" || s.kind === "line" ? [s.x] : []);
  assert.ok(Math.abs(Math.max(...points) - Math.min(...points) - 468) < 0.11);
});
for (const route of ["async", "file"] as const) for (const format of ["docx", "odt"]) it(`retains paragraph fill through ${route} ${format}`, async () => {
  const sample = cases.find(c => c.name === `${format}-paragraph-zero`)!;
  assert.deepEqual(inspect(await convert(sample.rtf, format, route), format), sample.paragraphs);
});

for (const route of ["sync", "command"] as const) for (const sample of cases.filter(c => c.name.includes("paragraph-") || c.name.endsWith("combined")))
it(`matches recorded RTF paragraph PDF bounds ${sample.name} (${route})`, async () => {
  const page = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  const warm = page.paths.filter(p => p.fillColor?.r === 1 && Math.abs(p.fillColor.g - 220 / 255) < 0.00001);
  const bounds = warm.map(p => {
    const points = p.segments.flatMap(s => s.kind === "rect" ? [[s.x, s.y], [s.x + s.width, s.y + s.height]] : s.kind === "move" || s.kind === "line" ? [[s.x, s.y]] : []);
    return [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))];
  });
  assert.equal(bounds.length, sample.pdf.length);
  for (const [index, rect] of bounds.entries()) rect.forEach((edge, i) => assert.ok(Math.abs(edge - sample.pdf[index]![i]!) < 0.00001, `${edge} != ${sample.pdf[index]![i]}`));
  assert.equal(page.glyphs.map(g => g.unicode).join(""), sample.paragraphs.map(p => p.text).join(""));
});

const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}{\colortbl;\red255\green220\blue180;\red180\green220\blue255;\red0\green0\blue0;}\f0\fs22 ${body}}`;
for (const [format, route] of [["docx", "sync"], ["docx", "command"], ["odt", "async"]] as const)
it(`scopes paragraph shading independently of character resets (${format} ${route})`, async () => {
  const rtf = document(String.raw`\cbpat1 Warm\par{\cbpat2 Cool\par}Restored\par\plain Plain\par\cbpat0 Zero\par\pard Reset\par\cbpat3 Black\par`);
  assert.deepEqual(inspect(await convert(rtf, format, route), format), [
    {text: "Warm", fill: "#ffdcb4"}, {text: "Cool", fill: "#b4dcff"}, {text: "Restored", fill: "#ffdcb4"},
    {text: "Plain", fill: "#ffdcb4"}, {text: "Zero", fill: "#ffdcb4"}, {text: "Reset", fill: null}, {text: "Black", fill: "#000000"}
  ]);
});

it("restores paragraph fill after group metadata eviction and keeps later inputs clean", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const bytes = encode(document(String.raw`\cbpat1 ${"{".repeat(260)}\cbpat2 Cool\par${"}".repeat(260)}Warm\par\pard Reset`));
    const position = await storage.append(bytes), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, bytes.length, true);
    assert.equal(snapshot.count, 3);
    assert.deepEqual(await Promise.all([0, 1, 2].map(i => text.paragraphFill(snapshot, i))), ["b4dcff", "ffdcb4", undefined]);
    const plain = encode(document("Plain")), next = await text.retain(await storage.append(plain), plain.length, true);
    assert.equal(await text.paragraphFill(next, 0), undefined);
    assert.equal(await text.paragraphFill(snapshot, 0), "b4dcff");
    assert.deepEqual(new Uint8Array(await storage.read(position, bytes.length)), bytes);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves source and existing output on paragraph fill ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const input = encode(document(String.raw`\cbpat1 Warm\par`)), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/source.rtf", input); await writeFuseFile(fs, "/source.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => await command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/source.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write() {}}}));
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.pdf", "source.rtf"]);
  } finally {await backing.destroy();}
});

for (const [format, route] of [["docx", "sync"], ["docx", "command"], ["odt", "async"]] as const)
it(`keeps cool word shading independent of warm paragraph shading (${format} ${route})`, async () => {
  const sample = cases.find(c => c.name === `${format}-combined`)!;
  const output = await convert(sample.rtf, format, route);
  assert.deepEqual(inspect(output, format), sample.paragraphs);
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  if (format === "docx") {
    const shaded = nodes.filter(n => n.name === "w:r" && n.children.some(p => p.name === "w:rPr" && p.children.some(s => s.name === "w:shd" && attr(s, "w:fill")?.toLowerCase() === "b4dcff")));
    assert.equal(shaded.flatMap(n => [...elements(n)].filter(n => n.name === "w:t").map(n => n.text)).join(""), "shaded");
  } else {
    const styles = new Set(nodes.filter(n => n.name === "style:style" && n.children.some(p => p.name === "style:text-properties" && attr(p, "fo:background-color")?.toLowerCase() === "#b4dcff")).map(n => attr(n, "style:name")));
    assert.equal(nodes.filter(n => n.name === "text:span" && styles.has(attr(n, "text:style-name"))).flatMap(n => [...elements(n)].map(n => n.text)).join(""), "shaded");
  }
});
for (const route of ["sync", "command"] as const) it(`paints both paragraph and word backgrounds in source order (${route})`, async () => {
  const sample = cases.find(c => c.name === "docx-combined")!;
  const page = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(page.paths.length, 2);
  assert.deepEqual(page.paths.map(p => [p.fillColor!.r, p.fillColor!.g, p.fillColor!.b].map(v => Math.round(v * 255))), [[255, 220, 180], [180, 220, 255]]);
  const rect = page.paths[1]!.segments.find(s => s.kind === "rect");
  assert.ok(rect?.kind === "rect");
  assert.equal(page.glyphs.filter(g => g.matrix[4] + g.advanceWidth / 2 > rect.x && g.matrix[4] + g.advanceWidth / 2 < rect.x + rect.width && g.baselineY > rect.y && g.baselineY < rect.y + rect.height).map(g => g.unicode).join(""), "shaded");
});
