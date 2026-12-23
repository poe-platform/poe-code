import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-character-padding.json" with {type: "json"};

type Route = "sync" | "async" | "file" | "command";
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function text(node: XmlElement): string {
  return node.localName === "s" ? " ".repeat(Number(attr(node, "c") ?? 1))
    : node.content.map(c => c.kind === "element" ? text(c) : c.kind === "text" ? c.text : "").join("");
}
async function convert(source: string, format: string, route: Route): Promise<Uint8Array> {
  const input = encode(source), original = input.slice(), args = ["--headless", "--convert-to", format, "/input.rtf"];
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
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
const points = (value: string | undefined) => value === undefined ? 0 : Number.parseFloat(value) * (value.endsWith("in") ? 72 : 1);
function inspect(output: Uint8Array, format: string) {
  const root = parseXml(decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  return nodes.filter(n => n.localName === "p").map(p => {
    assert.equal(p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "pBdr"), undefined);
    if (format === "odt") {
      function characters(node: XmlElement, border?: {width: number; space: number}): {character: string; width?: number; space?: number}[] {
        const props = nodes.find(n => n.localName === "style" && attr(n, "name") === attr(node, "style-name"))?.children.find(n => n.localName === "text-properties");
        if (attr(props, "border") === "none") border = undefined;
        else if (attr(props, "border")) {
          assert.equal(props?.attributes.find(a => a.localName === "padding")?.name, "loext:padding");
          border = {width: points(attr(props, "border")?.split(" ")[0]), space: points(attr(props, "padding"))};
        }
        if (node.localName === "s") return [...text(node)].map(character => ({character, ...border}));
        return node.content.flatMap(c => c.kind === "element" ? characters(c, border) : c.kind === "text" ? [...c.text].map(character => ({character, ...border})) : []);
      }
      return characters(p);
    }
    return [...elements(p)].filter(n => n.localName === "r").flatMap(run => {
      const props = run.children.find(n => n.localName === "rPr")?.children.find(n => n.localName === "bdr");
      return [...text(run)].map(character => ({character, ...(attr(props, "val") === "single" ? {
        width: Number(attr(props, "sz")) / 8,
        space: Number(attr(props, "space"))
      } : {})}));
    });
  });
}

// Saved LibreOffice WASM 2.7.2 metadata; compare per character so harmless run
// splitting does not obscure lost padding or leakage into surrounding text.
for (const sample of recorded.cases) for (const route of ["sync", "file"] as const) {
  if (sample.format === "odt" && route === "sync") continue;
  it(`retains recorded character-box padding: ${sample.name} (${route})`, async () => {
    const actual = inspect(await convert(sample.rtf, sample.format, route), sample.format);
    const expected = sample.paragraphs.map(p => p.segments.flatMap(s => {
      const properties = s.properties as Record<string, string>;
      const bordered = properties.val === "single" || !!properties.border && properties.border !== "none";
      return [...s.text].map(character => ({character, ...(bordered ? {
        width: properties.sz ? Number(properties.sz) / 8 : points(properties.border?.split(" ")[0]),
        space: properties.space ? Number(properties.space) : points(properties.padding)
      } : {})}));
    }));
    assert.deepEqual(actual.map(p => p.map(c => c.character).join("")), expected.map(p => p.map(c => c.character).join("")));
    for (const [i, paragraph] of expected.entries()) for (const [j, character] of paragraph.entries()) {
      assert.equal(actual[i]![j]!.space === undefined, character.space === undefined);
      if (character.space !== undefined) {
        assert.ok(Math.abs(actual[i]![j]!.space! - character.space) < 0.01, `padding for ${sample.name}: ${actual[i]![j]!.space}`);
        assert.ok(Math.abs(actual[i]![j]!.width! - character.width!) < 0.02);
      }
    }
  });
}

for (const route of ["async", "command"] as const) it(`exports character padding through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "docx-spaced")!;
  const paragraphs = inspect(await convert(sample.rtf, "docx", route), "docx");
  assert.deepEqual(paragraphs[0]!.filter(c => c.space !== undefined).map(c => [c.character, c.space]), [..."boxed"].map(c => [c, 4]));
});

for (const route of ["sync", "file"] as const) it(`reserves padding independently of stroke width in PDF (${route})`, async () => {
  const displays = [];
  for (const variant of ["solid", "spaced"] as const) {
    const sample = recorded.cases.find(c => c.name === `docx-${variant}`)!;
    const pdf = PdfDocument.load(await convert(sample.rtf, "pdf", route));
    assert.equal(pdf.pageCount, 1);
    const display = pdf.getPage(0).evaluateDisplayList();
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before boxed after.Second visible.");
    assert.equal(display.paths.length, 4);
    assert.deepEqual(display.paths.map(p => p.strokeWidth), recorded.geometry[variant].strokeWidths);
    displays.push(display);
  }
  const [base, spaced] = displays;
  const shifts = recorded.geometry.spaced.spans.flatMap((span, i) => [...span.text].map(() => ({
    x: span.origin[0]! - recorded.geometry.solid.spans[i]!.origin[0]!,
    y: span.origin[1]! - recorded.geometry.solid.spans[i]!.origin[1]!
  })));
  let characterIndex = 0;
  for (const [i, glyph] of spaced!.glyphs.entries()) {
    const shift = shifts[characterIndex]!;
    assert.equal(glyph.unicode, base!.glyphs[i]!.unicode);
    assert.ok(Math.abs(glyph.matrix[4] - base!.glyphs[i]!.matrix[4] - shift.x) < 0.01,
      `glyph ${i} horizontal shift: ${glyph.matrix[4] - base!.glyphs[i]!.matrix[4]}, expected ${shift.x}`);
    assert.ok(Math.abs(base!.glyphs[i]!.baselineY - glyph.baselineY - shift.y) < 0.01,
      `glyph ${i} vertical shift: ${base!.glyphs[i]!.baselineY - glyph.baselineY}, expected ${shift.y}`);
    characterIndex += [...glyph.unicode].length;
  }
});

for (const route of ["sync", "file"] as const) it(`preserves character padding scopes and paragraph independence (${route})`, async () => {
  const source = String.raw`{\rtf1 Before {\chbrdr\brdrs\brdrw20\brsp80 A{\plain B}C{\chbrdr\brdrs\brdrw60\brsp40 D}E\pard F\par G} after.\par}`;
  const paragraphs = inspect(await convert(source, "docx", route), "docx");
  const boxed = paragraphs.flat().filter(c => c.space !== undefined);
  assert.equal(paragraphs.map(p => p.map(c => c.character).join("")).join("\n"), "Before ABCDEF\nG after.");
  assert.deepEqual(boxed.map(c => [c.character, c.space, c.width]), [["A", 4, 1], ["C", 4, 1], ["D", 2, 3], ["E", 4, 1], ["F", 4, 1], ["G", 4, 1]]);
});

it("retains character padding through deep fresh groups without leaking hidden controls", async () => {
  const source = String.raw`{\rtf1{\chbrdr\brdrs\brsp80 A${"{".repeat(260)}\chbrdr\brdrs\brsp40 B${"}".repeat(260)}{\*\unknown\brsp200}C}D\par}`;
  const characters = inspect(await convert(source, "docx", "file"), "docx")[0]!;
  assert.deepEqual(characters.map(c => [c.character, c.space]), [["A", 4], ["B", 2], ["C", 4], ["D", undefined]]);
});

it("quantizes character padding from twips without changing stroke thickness", async () => {
  const sample = recorded.cases.find(c => c.name === "docx-spaced")!;
  for (const [twips, space] of [[0, 0], [19, 0], [20, 1], [79, 3], [80, 4], [620, 31]]) {
    const source = sample.rtf.replace(String.raw`\brsp80`, `\\brsp${twips}`);
    const boxed = inspect(await convert(source, "docx", "sync"), "docx")[0]!.filter(c => c.space !== undefined);
    assert.equal(boxed.length, 5);
    for (const character of boxed) {assert.equal(character.space, space); assert.equal(character.width, 1);}
  }
});

it("keeps character and paragraph border padding separate", async () => {
  const source = String.raw`{\rtf1\pard\brdrt\brdrs\brdrw20\brsp40 Before {\chbrdr\brdrs\brdrw20\brsp80 boxed} after.\par}`;
  const root = parseXml(decode(readZipArchiveEntries(await convert(source, "docx", "file")).get("word/document.xml")), {retainContent: true});
  const nodes = [...elements(root)];
  assert.equal(attr(nodes.find(n => n.localName === "pBdr")?.children.find(n => n.localName === "top"), "space"), "2");
  assert.equal(attr(nodes.find(n => n.localName === "bdr"), "space"), "4");
});

for (const format of ["docx", "odt"]) it(`changes only character padding metadata in ${format}`, async () => {
  const sample = recorded.cases.find(c => c.name === `${format}-spaced`)!;
  const spaced = readZipArchiveEntries(await convert(sample.rtf, format, "file"));
  const baseline = readZipArchiveEntries(await convert(sample.rtf.replace(String.raw`\brsp80`, String.raw`\brsp0`), format, "file"));
  const part = format === "docx" ? "word/document.xml" : "content.xml";
  assert.deepEqual([...spaced.keys()].sort(), [...baseline.keys()].sort());
  for (const [name, bytes] of spaced) if (name !== part) assert.deepEqual(bytes, baseline.get(name), name);
  function canonical(node: XmlElement): unknown {
    return {name: node.name, attributes: node.attributes.filter(a => !(node.localName === "bdr" && a.name === "w:space") && a.name !== "loext:padding"),
      content: node.content.map(c => c.kind === "element" ? canonical(c) : c)};
  }
  assert.deepEqual(canonical(parseXml(decode(spaced.get(part)), {retainContent: true})), canonical(parseXml(decode(baseline.get(part)), {retainContent: true})));
});

for (const failure of ["cancel", "output-limit"] as const) it(`keeps padded source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode(recorded.cases.find(c => c.name === "docx-spaced")!.rtf), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    if (failure === "cancel") controller.abort();
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

it("rejects invalid character padding without overwriting output", async () => {
  for (const value of ["", "-1", "640", "99999999999999999999"]) {
    const input = encode(String.raw`{\rtf1{\chbrdr\brdrs\brsp${value} boxed}\par}`), previous = encode("previous output");
    const files = new Map([["/input.rtf", input], ["/input.docx", previous]]);
    const result = runSofficeCliSync(["--convert-to", "docx", "/input.rtf"], files);
    assert.equal(result.exitCode, 1, `invalid padding ${value}`);
    assert.ok(result.stderr.includes("border") && result.stderr.includes("spac"), result.stderr);
    assert.deepEqual(files.get("/input.rtf"), input);
    assert.deepEqual(files.get("/input.docx"), previous);
  }
});
