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
import cases from "./rtf-paragraph-borders-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Ordinary 1pt black solid edges, zero gap.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(source: string, format: string, route: "sync" | "async" | "command" | "file") {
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
    const props = format === "docx" ? n.children.find(c => c.name === "w:pPr")?.children.find(c => c.name === "w:pBdr") : styles.get(attr(n, "text:style-name"))?.children.find(c => c.name === "style:paragraph-properties");
    const properties = format === "docx" ? Object.fromEntries((props?.children ?? []).map(edge => [edge.name.slice(2), Object.fromEntries(edge.attributes.map(a => [a.name.slice(2), a.value]))]))
      : Object.fromEntries((props?.attributes ?? []).filter(a => a.name.startsWith("fo:border") || a.name.startsWith("fo:padding")).map(a => [a.name.slice(3), a.value]));
    return {text: format === "docx" ? [...elements(n)].filter(c => c.name === "w:t").map(text).join("") : text(n), properties};
  });
}
function normalized(paragraphs: {text: string; properties: object}[]) {
  return paragraphs.map(p => {
    const properties: Record<string, unknown> = {...p.properties};
    if ("border" in properties) {
      for (const edge of ["top", "bottom", "left", "right"]) properties[`border-${edge}`] = properties.border;
      delete properties.border;
    }
    for (const key of Object.keys(properties)) if (properties[key] === "none" || key === "padding" && properties[key] === "0in") delete properties[key];
    return {...p, properties};
  });
}
for (const sample of cases) for (const route of (sample.format === "odt" ? ["async"] as const : ["sync", "command"] as const)) it(`retains recorded RTF paragraph borders ${sample.name} (${route})`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(normalized(inspect(await convert(sample.rtf, sample.format, route), sample.format)), normalized(sample.paragraphs));
});
for (const sample of cases) for (const route of ["sync", "command"] as const)
it(`matches recorded RTF border strokes and text placement ${sample.name} (${route})`, async () => {
  const page = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
  for (const [index, expected] of sample.pdf.glyphs.entries()) {
    const actual = page.glyphs[index ? 17 : 0]!;
    assert.ok(Math.abs(actual.matrix[4] - Number(expected[1])) < 0.11, `x: ${actual.matrix[4]} != ${expected[1]}`);
    assert.ok(Math.abs(actual.baselineY - Number(expected[2])) < 0.11, `y: ${actual.baselineY} != ${expected[2]}`);
  }
  assert.equal(page.paths.length, sample.pdf.paths.length);
  for (const expected of sample.pdf.paths) {
    assert.ok(page.paths.some(actual => actual.strokeWidth === expected.width && JSON.stringify(actual.strokeColor) === JSON.stringify(expected.color)
      && actual.segments.length === expected.segments.length && [false, true].some(reverse => actual.segments.every((segment, i) => {
        const point = expected.segments[reverse ? expected.segments.length - 1 - i : i]!;
        return (segment.kind === "move" || segment.kind === "line")
          && Math.abs(segment.x - point.x) < 0.11 && Math.abs(segment.y - point.y) < 0.11;
      }))), JSON.stringify({expected, actual: page.paths}));
  }
});

for (const [route, format] of [["file", "docx"], ["async", "docx"], ["command", "odt"], ["file", "pdf"], ["async", "pdf"]] as const)
it(`retains box borders via ${route} ${format}`, async () => {
  const sample = cases.find(c => c.name === `${format === "odt" ? "odt" : "docx"}-box`)!;
  const output = await convert(sample.rtf, format, route);
  if (format === "pdf") assert.equal(PdfDocument.load(output).getPage(0).evaluateDisplayList().paths.length, 4);
  else assert.deepEqual(normalized(inspect(output, format)), normalized(sample.paragraphs));
});

for (const [format, route] of [["docx", "sync"], ["docx", "command"], ["odt", "async"]] as const)
it(`restores scoped borders and removes only the selected edge (${format} ${route})`, async () => {
  const rtf = String.raw`{\rtf1\ansi\pard\brdrt\brdrs\brdrw20\brdrl\brdrs\brdrw20 TopLeft\par{\brdrt\brdrnone\b Left\par}Restored\par\plain Plain\par\pard Reset\par}`;
  const output = await convert(rtf, format, route), paragraphs = normalized(inspect(output, format));
  assert.deepEqual(paragraphs.map(p => p.text), ["TopLeft", "Left", "Restored", "Plain", "Reset"]);
  assert.deepEqual(paragraphs.map(p => Object.keys(p.properties).sort()), format === "docx"
    ? [["left", "top"], ["left"], ["left", "top"], ["left", "top"], []]
    : [["border-left", "border-top"], ["border-left"], ["border-left", "border-top"], ["border-left", "border-top"], []]);
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml"))))];
  assert.ok(format === "docx" ? nodes.some(n => n.name === "w:b") : nodes.some(n => attr(n, "fo:font-weight") === "bold"));
});

it("restores border state after group eviction and isolates retained snapshots", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const bytes = encode(String.raw`{\rtf1\pard\brdrt\brdrs\brdrw20 ${"{".repeat(260)}\brdrt\brdrnone\brdrl\brdrs Left\par${"}".repeat(260)}Top\par\pard Reset}`);
    const position = await storage.append(bytes), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, bytes.length, true);
    assert.equal(snapshot.count, 3);
    assert.deepEqual(await Promise.all([0, 1, 2].map(async i => Object.keys((await text.paragraphBox(snapshot, i))?.borders ?? {}))), [["left"], ["top"], []]);
    const plain = encode(String.raw`{\rtf1 Plain}`), next = await text.retain(await storage.append(plain), plain.length, true);
    assert.equal(await text.paragraphBox(next, 0), undefined);
    assert.deepEqual(Object.keys((await text.paragraphBox(snapshot, 0))!.borders), ["left"]);
    assert.deepEqual(new Uint8Array(await storage.read(position, bytes.length)), bytes);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["input", "output", "cancel"] as const) it(`preserves input and existing output on border conversion ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const input = encode(cases.find(c => c.name === "docx-box")!.rtf), previous = encode("previous PDF");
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
