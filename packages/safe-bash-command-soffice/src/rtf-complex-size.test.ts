import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-complex-size-cases.json" with {type: "json"};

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
function sizes(bytes: Uint8Array, format: "docx" | "odt") {
  const zip = readZipArchiveEntries(bytes);
  const root = parseXml(decode(zip.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const chars: [string, number, number][] = [];
  if (format === "docx") {
    const defaults = [...elements(parseXml(decode(zip.get("word/styles.xml")) || "<styles/>"))].find(n => n.name === "w:rPrDefault")?.children.find(n => n.name === "w:rPr");
    for (const p of [...elements(root)].filter(n => n.name === "w:p")) {
      assert.notEqual(attr(p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:bidi"), "w:val"), "1");
      for (const run of [...elements(p)].filter(n => n.name === "w:r")) {
        const properties = run.children.find(n => n.name === "w:rPr");
        const size = (name: string, fallback: number) => Number(attr(properties?.children.find(n => n.name === name), "w:val") ?? attr(defaults?.children.find(n => n.name === name), "w:val") ?? fallback * 2) / 2;
        for (const text of [...elements(run)].filter(n => n.name === "w:t")) for (const c of text.text) chars.push([c, size("w:sz", 11), size("w:szCs", 12)]);
      }
    }
  } else {
    const stylesRoot = parseXml(decode(zip.get("styles.xml")) || "<styles/>", {retainContent: true});
    const nodes = [...elements(stylesRoot), ...elements(root)];
    const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
    function apply(style: XmlElement | undefined, western: number, complex: number): [number, number] {
      const parent = styles.get(attr(style, "style:parent-style-name"));
      if (parent) [western, complex] = apply(parent, western, complex);
      const properties = style?.children.find(n => n.name === "style:text-properties");
      return [Number.parseFloat(attr(properties, "fo:font-size") ?? String(western)), Number.parseFloat(attr(properties, "style:font-size-complex") ?? String(complex))];
    }
    const defaults = apply(nodes.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"), 12, 12);
    function walk(node: XmlElement, western: number, complex: number) {
      [western, complex] = apply(styles.get(attr(node, "text:style-name")), western, complex);
      if (node.name === "text:s") {for (const c of " ".repeat(Number(attr(node, "text:c") ?? 1))) chars.push([c, western, complex]); return;}
      for (const part of node.content) {
        if (part.kind === "element") walk(part, western, complex);
        else if (part.kind === "text") for (const c of part.text) chars.push([c, western, complex]);
      }
    }
    for (const p of [...elements(root)].filter(n => n.name === "text:p")) {
      assert.notEqual(attr(styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties"), "style:writing-mode"), "rl-tb");
      walk(p, ...defaults);
    }
  }
  return chars;
}
function check(output: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  if (format === "pdf") {
    const pdf = PdfDocument.load(output);
    assert.equal(pdf.pageCount, 1);
    // Compare glyph identities and sizes independently of bidi trace emission order.
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    assert.deepEqual(glyphs.filter(g => g.unicode.trim()).map(g => JSON.stringify([g.unicode, g.fontSize])).sort(), sample.pdf.map(g => JSON.stringify(g)).sort());
  } else {
    const expected = sample.runs.flatMap(([text, western, complex]) => [...String(text)].map(c => [c, format === "odt" && western === 11 ? 12 : western, complex]));
    assert.deepEqual(sizes(output, format), expected);
  }
}

// One matrix for retained and buffered implementations; wrappers get focused checks.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt", "pdf"] : ["docx", "pdf"]) as Format[])
it(`retains independent RTF complex size: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});
for (const route of ["file", "async"] as const) it(`exposes independent RTF complex size through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "size-nested")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});

for (const route of ["command", "sync"] as const) it(`retains half-points and restores the RTF size selector across groups (${route})`, async () => {
  const source = String.raw`{\rtf1\fs25\rtlch\afs27 A{\ltrch\afs31 B}C{\afs19 D\plain E}F\ltrch G}`;
  assert.deepEqual(sizes(await convert(source, "docx", route), "docx"), [
    ["A", 12.5, 13.5], ["B", 15.5, 13.5], ["C", 12.5, 13.5], ["D", 12.5, 9.5], ["E", 12, 12], ["F", 12.5, 13.5], ["G", 12.5, 13.5]
  ]);
});

it("restores complex sizes across paged text, deep groups and hidden destinations", async () => {
  const value = "éאבג".repeat(1050);
  const source = String.raw`{\rtf1\fs25\rtlch\fs27\ltrch ` + "{".repeat(260)
    + String.raw`\rtlch\afs19\ltrch ` + String.raw`\u233?\u1488?\u1489?\u1490?`.repeat(1050)
    + "}".repeat(260) + String.raw`{\*\unknown\rtlch\fs99 HIDDEN}Z\plain E}`;
  const actual = sizes(await convert(source, "docx", "command"), "docx");
  assert.equal(actual.map(([c]) => c).join(""), value + "ZE");
  assert.deepEqual([...new Set(actual.slice(0, -2).map(([, western, complex]) => `${western}/${complex}`))], ["12.5/9.5"]);
  assert.deepEqual(actual.slice(-2), [["Z", 12.5, 13.5], ["E", 12, 12]]);
});

for (const mode of ["output-limit", "cancel"] as const) it(`cleans up complex-size conversion after ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancel") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(c => c.name === "size-nested")!.sources.docx);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
