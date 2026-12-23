import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import recorded from "./fixtures/rtf-border-spacing.json" with {type: "json"};

type Route = "sync" | "async" | "file" | "command";
const encode = (text: string) => new TextEncoder().encode(text);
const attribute = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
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
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function xml(output: Uint8Array, format: string): XmlElement {
  return parseXml(new TextDecoder().decode(readZipArchiveEntries(output).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
}
function docxBorders(root: XmlElement) {
  return [...elements(root)].filter(n => n.localName === "p").map(p => Object.fromEntries(
    (p.children.find(n => n.localName === "pPr")?.children.find(n => n.localName === "pBdr")?.children ?? [])
      .filter(n => !["nil", "none"].includes(attribute(n, "val") ?? ""))
      .map(n => [n.localName, Object.fromEntries(n.attributes.map(a => [a.localName, a.value]))])
  ));
}
function odtProperties(root: XmlElement) {
  const nodes = [...elements(root)];
  return nodes.filter(n => n.localName === "p").map(p => nodes.find(n => n.localName === "style" && attribute(n, "name") === attribute(p, "style-name"))?.children.find(n => n.localName === "paragraph-properties"));
}
const points = (value: string | undefined) => value === undefined ? 0 : Number.parseFloat(value) * (value.endsWith("in") ? 72 : value.endsWith("cm") ? 72 / 2.54 : value.endsWith("mm") ? 72 / 25.4 : 1);

// Compact saved-output properties from the recorded WASM inputs. PDF checks below
// isolate the gap from the stroke and paragraph spacing; no live oracle is used.
for (const route of ["sync", "file", "async", "command"] as const) for (const sample of recorded.cases) {
  if (route === "sync" && sample.format === "odt") continue;
  if ((route === "async" && sample.format === "docx" || route === "command") && !sample.name.endsWith("-spaced")) continue;
  it(`preserves recorded RTF border-to-text spacing: ${sample.name} (${route})`, async () => {
    const root = xml(await convert(sample.input, sample.format, route), sample.format);
    if (sample.format === "docx") {
      assert.deepEqual(docxBorders(root), sample.borders.map(b => b.properties));
      for (const n of elements(root)) if (n.localName === "spacing") assert.equal(Number(attribute(n, "before") ?? 0), 0);
    } else {
      const properties = odtProperties(root);
      assert.equal(properties.length, sample.borders.length);
      for (const [i, expected] of sample.borders.entries()) {
        const values = expected.properties as Record<string, string>;
        for (const edge of ["top", "bottom", "left", "right"]) {
          const border = attribute(properties[i], `border-${edge}`) ?? attribute(properties[i], "border") ?? "none";
          const expectedBorder = values[`border-${edge}`] ?? "none";
          assert.equal(border === "none", expectedBorder === "none", `${edge} presence`);
          if (expectedBorder !== "none") assert.ok(Math.abs(points(border.split(" ")[0]) - points(expectedBorder.split(" ")[0])) < 0.02);
          const padding = attribute(properties[i], `padding-${edge}`) ?? attribute(properties[i], "padding");
          assert.ok(Math.abs(points(padding) - points(values[`padding-${edge}`] ?? values.padding)) < 0.01, `${edge} padding: ${padding}`);
        }
        assert.equal(points(attribute(properties[i], "margin-top")), 0);
      }
    }
    const logicalText = (node: XmlElement): string => node.localName === "s" ? " ".repeat(Number(attribute(node, "c") ?? 1)) : node.content.map(child => child.kind === "element" ? logicalText(child) : child.kind === "text" ? child.text : "").join("");
    const text = [...elements(root)].filter(n => n.localName === (sample.format === "docx" ? "t" : "p")).map(logicalText).join("");
    assert.equal(text, "Border paragraph.Second visible.");
  });
}

for (const route of ["sync", "file"] as const) {
  it(`moves text four points without moving or thickening the top stroke (${route})`, async () => {
    const displays = [];
    for (const name of ["odt-top", "odt-spaced"]) {
      const pdf = PdfDocument.load(await convert(recorded.cases.find(c => c.name === name)!.input, "pdf", route));
      assert.equal(pdf.pageCount, 1);
      displays.push(pdf.getPage(0).evaluateDisplayList());
    }
    const [base, spaced] = displays;
    assert.equal(base!.paths.length, 1); assert.equal(spaced!.paths.length, 1);
    assert.deepEqual(spaced!.paths, base!.paths);
    assert.equal(spaced!.paths[0]!.strokeWidth, 1);
    assert.equal(spaced!.glyphs.map(g => g.unicode).join(""), "Border paragraph.Second visible.");
    for (const [i, glyph] of spaced!.glyphs.entries()) {
      assert.ok(Math.abs(base!.glyphs[i]!.baselineY - glyph.baselineY - 4) < 0.01);
      assert.equal(glyph.matrix[4], base!.glyphs[i]!.matrix[4]);
    }
  });

  it(`keeps selected-edge gaps independent through plain, pard and nested groups (${route})`, async () => {
    const source = String.raw`{\rtf1\pard\brdrt\brdrs\brdrw20\brsp80\brdrl\brdrs\brdrw20\brsp40 A\par{\brdrt\brsp120 B\par}C\par\plain D\par\brdrt\brsp0 E\par\brdrt\brdrnil F\par\pard G\par\brsp80 H\par}`;
    const borders = docxBorders(xml(await convert(source, "docx", route), "docx"));
    assert.deepEqual(borders.map(b => [b.top?.space, b.left?.space]), [["4", "2"], ["6", "2"], ["4", "2"], ["4", "2"], ["0", "2"], [undefined, "2"], [undefined, undefined], [undefined, undefined]]);
    for (const b of borders) for (const edge of Object.values(b)) assert.equal(edge.sz, "8");
  });
}

for (const route of ["sync", "file"] as const) it(`applies the gap only to the selected border on every side (${route})`, async () => {
  for (const [side, control] of [["top", "brdrt"], ["bottom", "brdrb"], ["left", "brdrl"], ["right", "brdrr"]]) {
    const source = `{\\rtf1\\pard\\brdrt\\brdrs\\brdrw20\\brdrb\\brdrs\\brdrw20\\brdrl\\brdrs\\brdrw20\\brdrr\\brdrs\\brdrw20\\${control}\\brsp80 Border paragraph.\\par\\pard Second visible.\\par}`;
    const borders = docxBorders(xml(await convert(source, "docx", route), "docx"));
    for (const [edge, border] of Object.entries(borders[0]!)) {
      assert.equal(border.space, edge === side ? "4" : "0");
      assert.equal(border.sz, "8");
    }
    assert.equal(Object.keys(borders[0]!).length, 4);
    assert.deepEqual(borders[1], {});
    if (route === "file") {
      const properties = odtProperties(xml(await convert(source, "odt", route), "odt"));
      for (const edge of ["top", "bottom", "left", "right"]) {
        assert.ok(Math.abs(points(attribute(properties[0], `padding-${edge}`) ?? attribute(properties[0], "padding")) - (edge === side ? 4 : 0)) < 0.01);
      }
    }
  }
});

it("restores border gaps through deeply nested retained groups and ignores hidden controls", async () => {
  const source = String.raw`{\rtf1\pard\brdrt\brdrs\brdrw20\brsp80 ${"{".repeat(260)}\brsp120 Inner\par${"}".repeat(260)}{\*\unknown\brsp200}Outer\par\pard Reset\par}`;
  const borders = docxBorders(xml(await convert(source, "docx", "file"), "docx"));
  assert.deepEqual(borders.map(b => b.top?.space), ["6", "4", undefined]);
});

for (const failure of ["cancel", "output-limit"] as const) it(`keeps spaced RTF source and previous output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = encode(recorded.cases.find(c => c.name === "odt-spaced")!.input), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    if (failure === "cancel") controller.abort();
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 1} : {},
      stdout: {async write() {}}, stderr: {async write() {}}
    }));
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt"]) it(`changes only the border gap in ${format} output`, async () => {
  const sample = recorded.cases.find(c => c.name === `${format}-spaced`)!;
  const spaced = readZipArchiveEntries(await convert(sample.input, format, "file"));
  const baseline = readZipArchiveEntries(await convert(sample.input.replace(String.raw`\brsp80`, String.raw`\brsp0`), format, "file"));
  assert.deepEqual([...spaced.keys()].sort(), [...baseline.keys()].sort());
  const part = format === "docx" ? "word/document.xml" : "content.xml";
  for (const [name, bytes] of spaced) if (name !== part) assert.deepEqual(bytes, baseline.get(name), name);
  function canonical(node: XmlElement, parent = ""): unknown {
    return {name: node.name, attributes: node.attributes.filter(a => !(parent === "w:pBdr" && a.name === "w:space") && !a.name.startsWith("fo:padding")),
      content: node.content.map(c => c.kind === "element" ? canonical(c, node.name) : c)};
  }
  const parse = (bytes: Uint8Array | undefined) => parseXml(new TextDecoder().decode(bytes), {retainContent: true});
  assert.deepEqual(canonical(parse(spaced.get(part))), canonical(parse(baseline.get(part))));
});

it("converts border-gap twips to whole points independently of width", async () => {
  // LibreOffice rtfdispatchvalue.cxx BRSP uses integer division by 20.
  for (const [twips, expected] of [[0, "0"], [19, "0"], [20, "1"], [79, "3"], [80, "4"]]) {
    const sample = recorded.cases.find(c => c.name === "docx-spaced")!;
    const borders = docxBorders(xml(await convert(sample.input.replace(String.raw`\brsp80`, `\\brsp${twips}`), "docx", "sync"), "docx"));
    assert.equal(borders[0]!.top!.space, expected);
    assert.equal(borders[0]!.top!.sz, "8");
  }
});

for (const route of ["sync", "file"] as const) it(`keeps side strokes outside their text padding (${route})`, async () => {
  for (const control of ["brdrb", "brdrl", "brdrr"]) {
    const source = recorded.cases.find(c => c.name === "odt-spaced")!.input.replace("brdrt", control);
    const base = PdfDocument.load(await convert(source.replace("brsp80", "brsp0"), "pdf", route)).getPage(0).evaluateDisplayList();
    const spaced = PdfDocument.load(await convert(source, "pdf", route)).getPage(0).evaluateDisplayList();
    assert.equal(base.paths.length, 1); assert.equal(spaced.paths.length, 1);
    assert.equal(spaced.paths[0]!.strokeWidth, base.paths[0]!.strokeWidth);
    const points = (path: typeof base.paths[number]) => path.segments.filter(s => s.kind === "move" || s.kind === "line");
    assert.deepEqual(points(spaced.paths[0]!), points(base.paths[0]!).map(p => ({...p, y: p.y - (control === "brdrb" ? 4 : 0)})));
    assert.equal(spaced.glyphs[0]!.baselineY, base.glyphs[0]!.baselineY);
    assert.ok(Math.abs(spaced.glyphs[0]!.matrix[4] - base.glyphs[0]!.matrix[4] - (control === "brdrl" ? 4 : 0)) < 0.01);
  }
});
