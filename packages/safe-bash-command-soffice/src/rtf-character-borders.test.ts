import pdfCases from "./rtf-character-borders-pdf.json" with {type: "json"};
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
import cases from "./rtf-character-borders-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Character-border scopes with ordinary 1pt solid borders, zero gap.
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
  function characters(n: XmlElement, color?: string): {char: string; color: string | undefined}[] {
    const props = format === "docx" ? n.children.find(c => c.name === "w:rPr")?.children.find(c => c.name === "w:bdr")
      : styles.get(attr(n, "text:style-name"))?.children.find(c => c.name === "style:text-properties");
    const border = props && attr(props, format === "docx" ? "w:val" : "loext:border");
    if (border) {
      color = border === "none" ? undefined : format === "docx" ? attr(props!, "w:color") : border.split("#")[1];
      if (color) {
        assert.equal(format === "docx" ? Number(attr(props!, "w:sz")) / 8 : Number(border.split("pt")[0]), 1);
        assert.equal(format === "docx" ? attr(props!, "w:space") : attr(props!, "loext:padding"), format === "docx" ? "0" : "0pt");
        assert.ok(format === "docx" ? border === "single" : border.includes(" solid "));
      }
    }
    if (n.name === "w:t" || n.name === "text:s") return [...text(n)].map(char => ({char, color: color?.toLowerCase()}));
    return n.content.flatMap(c => c.kind === "element" ? characters(c, color) : c.kind === "text" && format !== "docx" ? [...c.text].map(char => ({char, color: color?.toLowerCase()})) : []);
  }
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => characters(n));
}
function expected(sample: typeof cases[number]) {
  return sample.paragraphs.map(p => p.segments.flatMap(s => {
    const props = s.properties as Record<string, string>;
    return [...s.text].map(char => ({char, color: (props.color ?? props.border?.split("#")[1])?.toLowerCase()}));
  }));
}
for (const sample of cases) it(`retains recorded character-border scope ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  assert.deepEqual(inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format), expected(sample));
});
for (const route of ["file", "command"] as const) it(`retains character borders through ${route}`, async () => {
  for (const sample of cases.filter(c => c.name === "docx-fresh-none" || c.name === "odt-nested-color"))
    assert.deepEqual(inspect(await convert(sample.rtf, sample.format, route), sample.format), expected(sample));
});

for (const route of ["sync", "file"] as const) for (const reference of pdfCases) it(`paints recorded character borders ${reference.name} (${route})`, async () => {
  const sample = cases.find(c => c.name === reference.name)!;
  const pdf = PdfDocument.load(await convert(sample.rtf, "pdf", route));
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  const glyphs = display.glyphs.filter(g => g.unicode.trim());
  assert.equal(glyphs.map(g => g.unicode).join(""), reference.glyphs.map(g => g.text).join(""));
  for (const [i, glyph] of glyphs.entries()) {
    const target = reference.glyphs[i]!;
    assert.ok(Math.abs(glyph.matrix[4] - target.x) < 0.3, `${i} ${target.text}: x ${glyph.matrix[4]} vs ${target.x}`);
    assert.ok(Math.abs(glyph.baselineY - target.y) < 0.06, `${i} ${target.text}: y ${glyph.baselineY} vs ${target.y}`);
    assert.equal(glyph.fontSize, target.size);
  }
  assert.equal(display.paths.length, reference.paths.length);
  for (const [i, path] of display.paths.entries()) {
    const target = reference.paths[i]!;
    assert.equal(path.strokeWidth, target.width);
    for (const component of ["r", "g", "b"] as const) assert.ok(Math.abs(path.strokeColor![component] - target.color![component]) < 0.000001);
    const points = path.segments.flatMap(s => "x" in s ? [[s.x, s.y]] : []);
    assert.equal(points.length, target.points.length);
    for (const [j, point] of points.entries()) for (const [axis, value] of point.entries())
      assert.ok(Math.abs(value - target.points[j]![axis]!) < 0.3, `stroke ${i} point ${j} axis ${axis}: ${value} vs ${target.points[j]![axis]}`);
  }
});

it("restores border identity after group eviction and isolates retained snapshots", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const sample = cases.find(c => c.name === "docx-solid")!;
    const source = encode(sample.rtf.replace("boxed", "A" + "{".repeat(260) + String.raw`\chbrdr\brdrnone B` + "}".repeat(260) + "C"));
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, source.length, true);
    const styles = [];
    for await (const style of text.styles(snapshot, 0)) styles.push(style);
    assert.deepEqual(styles.filter(s => s.border).map(s => [s.start, s.length, s.border]), [
      [7, 1, {width: 1, space: 0, color: "000000"}], [9, 1, {width: 1, space: 0, color: "000000"}]
    ]);
    const plain = encode(cases.find(c => c.name === "docx-plain")!.rtf);
    const next = await text.retain(await storage.append(plain), plain.length, true);
    for await (const style of text.styles(next, 0)) assert.equal(style.border, undefined);
    const again = []; for await (const style of text.styles(snapshot, 0)) again.push(style);
    assert.deepEqual(again, styles);
    assert.deepEqual(await storage.read(position, source.length), source);
  } finally {await storage.close(); await fs.destroy();}
});

for (const failure of ["output limit", "cancellation", "invalid color"] as const) it(`preserves bordered input and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const sample = cases.find(c => c.name === "docx-solid")!;
  const source = encode(failure === "invalid color" ? sample.rtf.replace(String.raw`\brdrcf0`, String.raw`\brdrcf2`) : sample.rtf), previous = encode("existing PDF");
  try {
    await writeFuseFile(fs, "/source.rtf", source); await writeFuseFile(fs, "/source.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/source.rtf"], {
      filesystem: {...fs, async publish(...args) {if (failure === "cancellation") controller.abort(); return fs.publish!(...args);}}, signal: controller.signal,
      limits: failure === "output limit" ? {maxOutputBytes: 10} : {}, stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "invalid color") assert.equal((await operation).exitCode, 1);
    else await assert.rejects(operation, failure === "cancellation" ? {name: "AbortError"} : /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/source.rtf"), source);
    assert.deepEqual(await readFuseFile(fs, "/source.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.pdf", "source.rtf"]);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const) it(`keeps character borders separate from paragraph and hidden controls (${route})`, async () => {
  const sample = cases.find(c => c.name === "docx-solid")!;
  for (const controls of [String.raw`\brdrt\brdrs\brdrw20\brdrnone `, String.raw`{\*\unknown\brdrnone hidden}`, String.raw`{\chbrdr\brdrnone}`]) {
    const output = await convert(sample.rtf.replace("boxed", controls + "boxed"), "docx", route);
    assert.deepEqual(inspect(output, "docx"), expected(sample));
    const root = parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true});
    assert.equal([...elements(root)].filter(n => n.name === "w:pBdr").length, 0);
  }
  const source = sample.rtf.replace("Before", String.raw`\brdrt\brdrs\brdrw20 Before`).replace("boxed", String.raw`\b\i boxed`);
  const output = await convert(source, "docx", route);
  assert.deepEqual(inspect(output, "docx"), expected(sample));
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("word/document.xml")), {retainContent: true}))];
  const boxed = nodes.find(n => n.name === "w:r" && [...elements(n)].some(c => c.name === "w:bdr"))!;
  assert.ok([...elements(boxed)].some(n => n.name === "w:b"));
  assert.ok([...elements(boxed)].some(n => n.name === "w:i"));
  const top = nodes.find(n => n.name === "w:pBdr")!.children.find(n => n.name === "w:top")!;
  assert.equal(attr(top, "w:val"), "single");
  assert.equal(attr(top, "w:sz"), "8");
});
