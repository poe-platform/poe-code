import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-complex-italic-cases.json" with {type: "json"};

type Format = "docx" | "odt" | "pdf";
type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(source: string, format: Format, route: Route) {
  const input = encode(source), original = input.slice(), files = new Map([["/input.rtf", input]]);
  const args = ["--headless", "--convert-to", format, "/input.rtf"];
  if (route === "sync" || route === "async") {
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(input, original);
    return files.get(`/input.${format}`)!;
  }
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), [`input.${format}`, "input.rtf"].sort());
    return await readFuseFile(fs, `/input.${format}`);
  } finally {await fs.destroy();}
}
type Emphasis = [boolean, boolean, boolean, boolean];
function emphasis(bytes: Uint8Array, format: "docx" | "odt") {
  const zip = readZipArchiveEntries(bytes);
  const root = parseXml(decode(zip.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const chars: [string, ...Emphasis][] = [];
  if (format === "docx") {
    for (const p of [...elements(root)].filter(n => n.name === "w:p")) {
      assert.notEqual(attr(p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:bidi"), "w:val"), "1");
      for (const run of [...elements(p)].filter(n => n.name === "w:r")) {
        const properties = run.children.find(n => n.name === "w:rPr");
        const enabled = (name: string) => {const node = properties?.children.find(n => n.name === name); return !!node && !["0", "false", "off"].includes(attr(node, "w:val") ?? "true");};
        for (const text of [...elements(run)].filter(n => n.name === "w:t")) for (const c of text.text) chars.push([c, enabled("w:b"), enabled("w:i"), enabled("w:bCs"), enabled("w:iCs")]);
      }
    }
  } else {
    const nodes = [...elements(parseXml(decode(zip.get("styles.xml")) || "<styles/>")), ...elements(root)];
    const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
    function apply(style: XmlElement | undefined, inherited: Emphasis): Emphasis {
      const parent = styles.get(attr(style, "style:parent-style-name"));
      if (parent) inherited = apply(parent, inherited);
      const properties = style?.children.find(n => n.name === "style:text-properties");
      return ["fo:font-weight", "fo:font-style", "style:font-weight-complex", "style:font-style-complex"].map((name, i) => {
        const value = attr(properties, name); return value === undefined ? inherited[i] : value === (i % 2 ? "italic" : "bold");
      }) as Emphasis;
    }
    const defaults = apply(nodes.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"), [false, false, false, false]);
    function walk(node: XmlElement, state: Emphasis) {
      state = apply(styles.get(attr(node, "text:style-name")), state);
      if (node.name === "text:s") {for (const c of " ".repeat(Number(attr(node, "text:c") ?? 1))) chars.push([c, ...state]); return;}
      for (const part of node.content) {
        if (part.kind === "element") walk(part, state);
        else if (part.kind === "text") for (const c of part.text) chars.push([c, ...state]);
      }
    }
    for (const p of [...elements(root)].filter(n => n.name === "text:p")) {
      assert.notEqual(attr(styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties"), "style:writing-mode"), "rl-tb");
      walk(p, defaults);
    }
  }
  return chars;
}
function check(output: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const key = (c: string, font: string) => JSON.stringify([c, font.split("+").at(-1)?.replaceAll("-", "")]);
    assert.deepEqual(glyphs.filter(g => g.unicode.trim()).map(g => key(g.unicode, g.fontName)).sort(), sample.pdf.map(([c, font]) => key(c!, font!)).sort());
  } else {
    const expected = sample.runs.flatMap(([text, ...state]) => [...String(text)].map(c => [c, ...state]));
    assert.deepEqual(emphasis(output, format), expected);
  }
}

// Retained and buffered paths each get the matrix; wrappers share their implementations.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt", "pdf"] : ["docx", "pdf"]) as Format[])
it(`retains independent RTF complex italic: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});
for (const route of ["file", "async"] as const) it(`exposes independent RTF complex italic through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "italic-nested")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});
for (const route of ["command", "sync"] as const) it(`restores the italic selector, aliases and Western state across groups (${route})`, async () => {
  const source = String.raw`{\rtf1\b\rtlch\ai A{\ltrch\ai B}C{\ai0 D\plain E}F\ltrch G}`;
  assert.deepEqual(emphasis(await convert(source, "docx", route), "docx"), [
    ["A", true, false, false, true], ["B", true, true, false, true], ["C", true, false, false, true],
    ["D", true, false, false, false], ["E", false, false, false, false], ["F", true, false, false, true], ["G", true, false, false, true]
  ]);
});
it("restores complex italic across paged text, deep groups and hidden destinations", async () => {
  const value = "éאבג".repeat(1050);
  const source = String.raw`{\rtf1\rtlch\i\ltrch ` + "{".repeat(260)
    + String.raw`\rtlch\ai0\ltrch ` + String.raw`\u233?\u1488?\u1489?\u1490?`.repeat(1050)
    + "}".repeat(260) + String.raw`{\*\unknown\rtlch\ai0 HIDDEN}Z\plain E}`;
  const actual = emphasis(await convert(source, "docx", "command"), "docx");
  assert.equal(actual.map(([c]) => c).join(""), value + "ZE");
  assert.ok(actual.slice(0, -2).every(([, b, i, bCs, iCs]) => !b && !i && !bCs && !iCs));
  assert.deepEqual(actual.slice(-2), [["Z", false, false, false, true], ["E", false, false, false, false]]);
});
for (const mode of ["output-limit", "cancel"] as const) it(`cleans up complex-italic conversion after ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancel") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(c => c.name === "italic-nested")!.sources.docx);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
