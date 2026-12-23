import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-border-width-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// ODT serializes the ordinary 1pt border as 0.99pt; the thick border is exactly 3pt.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const routes = ["sync", "async", "command", "file"] as const;
async function convert(source: string, format: string, route: typeof routes[number]) {
  const input = encode(source), original = input.slice(), args = ["--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(output: Uint8Array, format: string) {
  const parts = readZipArchiveEntries(output);
  const nodes = [...elements(parseXml(decode(parts.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true}))];
  const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
  const text = (n: XmlElement): string => n.name === "text:s" ? " ".repeat(Number(attr(n, "text:c") ?? 1)) : n.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
  return nodes.filter(n => n.name === (format === "docx" ? "w:p" : "text:p")).map(n => {
    const props = format === "docx" ? n.children.find(c => c.name === "w:pPr")?.children.find(c => c.name === "w:pBdr") : styles.get(attr(n, "text:style-name"))?.children.find(c => c.name === "style:paragraph-properties");
    const widths: Record<string, number> = {};
    for (const side of ["top", "bottom", "left", "right"]) {
      if (format === "docx") {
        const border = props?.children.find(c => c.name === `w:${side}`);
        if (border && attr(border, "w:val") === "single") widths[side] = Number(attr(border, "w:sz")) / 8;
      } else {
        const border = props && (attr(props, `fo:border-${side}`) ?? attr(props, "fo:border"));
        if (border && border !== "none") widths[side] = Number.parseFloat(border);
      }
    }
    return {text: format === "docx" ? [...elements(n)].filter(c => c.name === "w:t").map(text).join("") : text(n), widths};
  });
}
for (const sample of cases) it(`preserves recorded RTF border widths: ${sample.name}`, async () => {
  assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
  const actual = inspect(await convert(sample.rtf, sample.format, sample.format === "docx" ? "sync" : "async"), sample.format);
  assert.deepEqual(actual.map(p => p.text), sample.text);
  actual.forEach((paragraph, i) => {
    const expected = sample.widths[i]!;
    assert.deepEqual(Object.keys(paragraph.widths).sort(), Object.keys(expected).sort());
    for (const [side, width] of Object.entries(expected)) assert.ok(Math.abs(paragraph.widths[side]! - width) <= 0.011);
  });
});
for (const [format, route] of [["docx", "command"], ["odt", "file"]] as const) it(`keeps thick border through ${route} ${format}`, async () => {
  const sample = cases.find(c => c.name === `${format}-thick`)!;
  assert.deepEqual(inspect(await convert(sample.rtf, format, route), format), [{text: "Border paragraph.", widths: {top: 3}}, {text: "Second visible.", widths: {}}]);
});
const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\f0\fs22 ${body}}`;
for (const [format, route] of [["docx", "sync"], ["odt", "command"]] as const) it(`maps twips without losing hairlines or unrelated side widths (${format})`, async () => {
  const source = document(String.raw`\pard\brdrt\brdrs\brdrw60\brdrl\brdrs\brdrw20 A\par\brdrt\brdrw1 B\par\brdrw2 C\par\brdrw7 D\par\plain E\par\brdrnone F\par\pard G`);
  const left = format === "odt" ? 0.99 : 1;
  assert.deepEqual(inspect(await convert(source, format, route), format).map(p => p.widths), [
    {top: 3, left}, {top: 0.125, left}, {top: 0.125, left}, {top: 0.25, left}, {top: 0.25, left}, {left}, {}
  ]);
});
it("restores group border widths and does not invent edges for an unselected width", async () => {
  const source = document(String.raw`\brdrw60 Unselected\par\brdrt\brdrs\brdrw20 A\par{\brdrw60 B\par}\plain C\par\pard D`);
  assert.deepEqual(inspect(await convert(source, "docx", "sync"), "docx").map(p => p.widths), [{}, {top: 1}, {top: 3}, {top: 1}, {}]);
});
for (const [name, route] of [...routes.map(route => ["docx-thick", route] as const), ["odt-thick", "async"] as const]) it(`reserves and paints three points for ${name} (${route})`, async () => {
  const sample = cases.find(c => c.name === name)!;
  const thick = PdfDocument.load(await convert(sample.rtf, "pdf", route)).getPage(0).evaluateDisplayList();
  const thin = PdfDocument.load(await convert(sample.rtf.replace(String.raw`\brdrw60`, String.raw`\brdrw20`), "pdf", route)).getPage(0).evaluateDisplayList();
  assert.equal(thick.glyphs.map(g => g.unicode).join(""), sample.text.join(""));
  assert.equal(thick.paths.length, 1);
  assert.equal(thick.paths[0]!.strokeWidth, sample.pdf!.width);
  assert.equal(thin.paths[0]!.strokeWidth, 1);
  assert.equal(thick.paths[0]!.segments.length, sample.pdf!.segments.length);
  thick.paths[0]!.segments.forEach((segment, index) => {
    const expected = sample.pdf!.segments[index]!;
    assert.equal(segment.kind, expected.kind);
    assert.ok(segment.kind === "move" || segment.kind === "line");
    // Writer rounds horizontal page geometry to twips independently of border width.
    assert.ok(Math.abs(segment.x - expected.x) <= 0.051);
    assert.equal(segment.y, expected.y);
  });
  assert.ok(Math.abs(thick.glyphs[0]!.baselineY - sample.pdf!.firstBaseline) < 0.01);
  assert.ok(Math.abs(thick.glyphs.at(-1)!.baselineY - sample.pdf!.lastBaseline) < 0.01);
  assert.ok(Math.abs(Math.abs(thick.glyphs[0]!.baselineY - thin.glyphs[0]!.baselineY) - 2) < 0.01);
});
it("restores widths after deeply nested groups and keeps subsequent conversions clean", async () => {
  const source = document(String.raw`\brdrt\brdrs\brdrw20 ${"{".repeat(260)}\brdrw60 Inner\par${"}".repeat(260)}Outer\par\pard Reset`);
  assert.deepEqual(inspect(await convert(source, "docx", "file"), "docx").map(p => p.widths), [{top: 3}, {top: 1}, {}]);
  assert.deepEqual(inspect(await convert(document("Clean"), "docx", "file"), "docx").map(p => p.widths), [{}]);
});
for (const failure of ["input", "output", "cancel"] as const) it(`preserves source and existing output on thick border ${failure}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);}
  };
  const input = encode(cases.find(c => c.name === "docx-thick")!.rtf), previous = encode("previous PDF");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input" ? {maxInputBytes: 1} : failure === "output" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => await command.execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {if (failure === "cancel") controller.abort();}}, stderr: {async write() {}}}));
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await backing.destroy();}
});
for (const format of ["docx", "odt"]) it(`changes only border thickness in ${format} output`, async () => {
  const sample = cases.find(c => c.name === `${format}-thick`)!;
  const thick = readZipArchiveEntries(await convert(sample.rtf, format, format === "docx" ? "sync" : "async"));
  const thin = readZipArchiveEntries(await convert(sample.rtf.replace(String.raw`\brdrw60`, String.raw`\brdrw20`), format, format === "docx" ? "sync" : "async"));
  assert.deepEqual([...thick.keys()].sort(), [...thin.keys()].sort());
  const part = format === "docx" ? "word/document.xml" : "content.xml";
  for (const [name, bytes] of thick) if (name !== part) assert.deepEqual(bytes, thin.get(name), name);
  function canonical(node: XmlElement, parent = ""): unknown {
    return {name: node.name, attributes: node.attributes.map(a => ({name: a.name,
      value: parent === "w:pBdr" && a.name === "w:sz" ? "width" : a.name.startsWith("fo:border") && a.value.includes(" ") ? a.value.slice(a.value.indexOf(" ")) : a.value})),
    content: node.content.map(c => c.kind === "element" ? canonical(c, node.name) : c)};
  }
  assert.deepEqual(canonical(parseXml(decode(thick.get(part)), {retainContent: true})), canonical(parseXml(decode(thin.get(part)), {retainContent: true})));
});
