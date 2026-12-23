import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-logical-indent.json" with {type: "json"};

type Route = "command" | "file" | "async" | "sync";
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
async function convert(source: string, route: Route, format: string) {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
function lines(bytes: Uint8Array) {
  const pdf = PdfDocument.load(bytes), result: {text: string; x: number}[] = [];
  assert.equal(pdf.pageCount, 1);
  const rows = new Map<number, {text: string; x: number}[]>();
  for (const glyph of pdf.getPage(0).evaluateDisplayList().glyphs) {
    const y = Math.round(glyph.baselineY * 100), row = rows.get(y) ?? [];
    row.push({text: glyph.unicode, x: glyph.matrix[4]}); rows.set(y, row);
  }
  for (const row of rows.values()) {
    row.sort((a, b) => a.x - b.x);
    result.push({text: row.map(glyph => glyph.text).join("").trimEnd(), x: Math.round(row[0]!.x * 100) / 100});
  }
  return result;
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(value => value.localName === name)?.value;
function paragraphs(bytes: Uint8Array, format: string) {
  const root = parseXml(decode(readZipArchiveEntries(bytes).get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const nodes = [...elements(root)], styles = nodes.filter(node => node.localName === "style");
  const text = (node: XmlElement): string => node.name === "text:s" ? " ".repeat(Number(attr(node, "c") ?? 1))
    : node.content.map(child => child.kind === "element" ? text(child) : child.kind === "text" ? child.text : "").join("");
  return nodes.filter(node => node.localName === "p").map(node => {
    if (format === "docx") {
      const properties = node.children.find(node => node.localName === "pPr"), indent = properties?.children.find(node => node.localName === "ind");
      return {text: [...elements(node)].filter(node => node.localName === "t").map(node => node.text).join(""),
        left: Number(attr(indent, "left") ?? 0) / 20, right: Number(attr(indent, "right") ?? 0) / 20,
        first: (Number(attr(indent, "firstLine") ?? 0) - Number(attr(indent, "hanging") ?? 0)) / 20,
        rtl: properties?.children.some(node => node.localName === "bidi" && attr(node, "val") !== "0") ?? false};
    }
    const style = styles.find(style => attr(style, "name") === attr(node, "style-name")), properties = style?.children.find(node => node.localName === "paragraph-properties");
    return {text: text(node), left: parseFloat(attr(properties, "margin-left") ?? "0"), right: parseFloat(attr(properties, "margin-right") ?? "0"),
      first: parseFloat(attr(properties, "text-indent") ?? "0"), rtl: attr(properties, "writing-mode") === "rl-tb"};
  });
}

// Direct output of the recorded WASM wrapper. Exercise each renderer once;
// the file/async adapters below share these implementations.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases) {
  it(`preserves recorded logical indent ${sample.name} in PDF (${route})`, async () => {
    assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
    const actual = lines(await convert(sample.rtf, route, "pdf"));
    if (!sample.name.includes("rtl")) assert.deepEqual(actual, sample.lines);
    else {
      // Latin RTL fixture: verify the physical boundary and wrapping without
      // claiming parity for the separately maintained bidi/font shaping.
      const physical = lines(await convert(sample.rtf.replaceAll("\\lin", "\\li").replaceAll("\\rin", "\\ri"), route, "pdf"));
      assert.deepEqual(actual, physical);
      assert.ok(Math.abs(actual[0]!.x - sample.lines[0]!.x) < 1);
      assert.equal(actual[0]!.text, sample.lines[0]!.text);
    }
  });
  if (route === "command" || sample.format === "docx")
  it(`preserves recorded logical indent ${sample.name} in ${sample.format} (${route})`, async () => {
    // WASM ODT serializes rounded inches; compare at the source's twip precision.
    const expected = sample.paragraphs.map(p => ({...p, left: Math.round(p.left * 20) / 20, right: Math.round(p.right * 20) / 20, first: Math.round(p.first * 20) / 20}));
    assert.deepEqual(paragraphs(await convert(sample.rtf, route, sample.format), sample.format), expected);
  });
}

for (const route of ["file", "async"] as const) it(`exposes logical indentation through ${route}`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "docx-both")!;
  assert.deepEqual(lines(await convert(sample.rtf, route, "pdf")), sample.lines);
  assert.deepEqual(paragraphs(await convert(sample.rtf, route, "docx"), "docx"), sample.paragraphs);
});

for (const route of ["command", "sync"] as const) it(`scopes RIN with paragraph state and independent run formatting (${route})`, async () => {
  const source = String.raw`{\rtf1\ansi{\fonttbl{\f0 Calibri;}}{\stylesheet{\s1\b Heading;}}\f0\fs22\s1\lin180\fi-360\rin720 A\par${"{".repeat(260)}\rin-37 {\b B}\par${"}".repeat(260)}\plain C\par{\*\unknown\rin1440 hidden}\rin0 D\par\pard E}`;
  const bytes = await convert(source, route, "docx"), actual = paragraphs(bytes, "docx");
  assert.deepEqual(actual, [
    {text: "A", left: 9, right: 36, first: -18, rtl: false},
    {text: "B", left: 9, right: -1.85, first: -18, rtl: false},
    {text: "C", left: 9, right: 36, first: -18, rtl: false},
    {text: "D", left: 9, right: 0, first: -18, rtl: false},
    {text: "E", left: 0, right: 0, first: 0, rtl: false}
  ]);
  const root = parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  assert.ok([...elements(root)].some(node => node.localName === "pStyle"));
  assert.ok([...elements(root)].some(node => node.localName === "b" && attr(node, "val") !== "0"));
  const directed = source.replace("\\rin720", "\\rin720\\rtlpar").replace("\\rin-37", "\\ltrpar\\rin-37");
  assert.deepEqual(paragraphs(await convert(directed, route, "docx"), "docx").map(p => [p.right, p.rtl]), [[36, true], [-1.85, false], [36, true], [0, true], [0, false]]);
});

for (const route of ["command", "sync"] as const) it(`scopes LIN with paragraph state and independent run formatting (${route})`, async () => {
  const source = String.raw`{\rtf1\ansi{\fonttbl{\f0 Calibri;}}{\stylesheet{\s1\b Heading;}}\f0\fs22\s1\lin720\fi-360\ri180 A\par${"{".repeat(260)}\lin-240 {\b B}\par${"}".repeat(260)}\plain C\par{\*\unknown\lin1440 hidden}\lin0 D\par\pard E}`;
  const bytes = await convert(source, route, "docx"), actual = paragraphs(bytes, "docx");
  assert.deepEqual(actual, [
    {text: "A", left: 36, right: 9, first: -18, rtl: false},
    {text: "B", left: -12, right: 9, first: -18, rtl: false},
    {text: "C", left: 36, right: 9, first: -18, rtl: false},
    {text: "D", left: 0, right: 9, first: -18, rtl: false},
    {text: "E", left: 0, right: 0, first: 0, rtl: false}
  ]);
  const root = parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  assert.ok([...elements(root)].some(node => node.localName === "pStyle"));
  assert.ok([...elements(root)].some(node => node.localName === "b" && attr(node, "val") !== "0"));
  const directed = source.replace("\\lin720", "\\lin720\\rtlpar").replace("\\lin-240", "\\ltrpar\\lin-240");
  assert.deepEqual(paragraphs(await convert(directed, route, "docx"), "docx").map(p => [p.left, p.rtl]), [[36, true], [-12, false], [36, true], [0, true], [0, false]]);
});

for (const mode of ["output limit", "cancellation"] as const)
it(`keeps logical-indent output atomic and cleans scratch files on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancellation") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(sample => sample.name === "docx-both")!.rtf), previous = encode("previous output");
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {filesystem: fs, signal: controller.signal,
    limits: mode === "output limit" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write() {}}
  }), error => mode === "cancellation" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
});

for (const route of ["async", "sync"] as const) for (const control of ["lin", "rin"])
it(`rejects invalid ${control} indents before replacing output (${route})`, async () => {
  for (const [value, diagnostic] of [["", "Invalid RTF paragraph indent"], ["9007199254740992", "Invalid RTF paragraph indent"], ["9360", "no text width"]] as const) {
    const input = encode(`{\\rtf1\\ansi \\${control}${value} Text}`), previous = encode("previous output");
    const files = new Map([["/input.rtf", input], ["/input.pdf", previous]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(["--convert-to", "pdf", "/input.rtf"], files);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(diagnostic), result.stderr);
    assert.deepEqual(files.get("/input.rtf"), input);
    assert.deepEqual(files.get("/input.pdf"), previous);
  }
});
