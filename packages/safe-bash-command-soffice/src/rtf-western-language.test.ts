import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-western-language-cases.json" with {type: "json"};

type Format = "docx" | "odt";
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
function languages(bytes: Uint8Array, format: Format) {
  const zip = readZipArchiveEntries(bytes);
  const root = parseXml(decode(zip.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const chars: [string, string][] = [];
  if (format === "docx") {
    for (const run of [...elements(root)].filter(n => n.name === "w:r")) {
      const language = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:lang");
      assert.equal(attr(language, "w:bidi"), undefined);
      assert.equal(attr(language, "w:eastAsia"), undefined);
      for (const text of [...elements(run)].filter(n => n.name === "w:t"))
        for (const c of text.text) chars.push([c, attr(language, "w:val") ?? "en-US"]);
    }
  } else {
    const nodes = [...elements(parseXml(decode(zip.get("styles.xml")) || "<styles/>")), ...elements(root)];
    const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
    function apply(style: XmlElement | undefined, inherited: string): string {
      const parent = styles.get(attr(style, "style:parent-style-name"));
      if (parent) inherited = apply(parent, inherited);
      const properties = style?.children.find(n => n.name === "style:text-properties");
      const language = attr(properties, "fo:language"), country = attr(properties, "fo:country");
      return language && country ? `${language}-${country}` : inherited;
    }
    const defaults = apply(nodes.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"), "en-US");
    function walk(node: XmlElement, state: string) {
      state = apply(styles.get(attr(node, "text:style-name")), state);
      if (node.name === "text:s") {for (const c of " ".repeat(Number(attr(node, "text:c") ?? 1))) chars.push([c, state]); return;}
      for (const part of node.content) {
        if (part.kind === "element") walk(part, state);
        else if (part.kind === "text") for (const c of part.text) chars.push([c, state]);
      }
    }
    for (const p of [...elements(root)].filter(n => n.name === "text:p")) walk(p, defaults);
  }
  return chars;
}
function check(output: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  assert.deepEqual(languages(output, format), sample.runs.flatMap(([text, language]) => [...text!].map(c => [c, language])));
}
// The retained and buffered implementations each get the recorded matrix.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt"] : ["docx"]) as Format[])
it(`retains Western RTF language: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});
for (const route of ["file", "async"] as const) it(`exposes Western RTF language through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "western-nested")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});
for (const route of ["command", "sync"] as const) it(`restores language selectors, defaults and hidden destinations (${route})`, async () => {
  const source = String.raw`{\rtf1\deflang1031\plain A{\lang1036 B{\rtlch\lang1025 C}D{\dbch\lang1041 E}F{\plain G}H}{\*\unknown\lang1055 HIDDEN}I\langfe1041 J\loch\alang1055 K\pard L}`;
  assert.deepEqual(languages(await convert(source, "docx", route), "docx"), [..."ABCDEFGHIJKL"].map((c, i) => [c, ["de-DE", "fr-FR", "fr-FR", "fr-FR", "fr-FR", "fr-FR", "de-DE", "fr-FR", "de-DE", "de-DE", "tr-TR", "tr-TR"][i]]));
});
it("restores Western language across paged text and deep groups", async () => {
  const source = String.raw`{\rtf1\lang1055 ` + "{".repeat(260) + String.raw`\lang1036 ` + String.raw`\u233?`.repeat(4200) + "}".repeat(260) + String.raw`Z\plain E}`;
  const actual = languages(await convert(source, "docx", "command"), "docx");
  assert.ok(actual.slice(0, -2).every(([, language]) => language === "fr-FR"));
  assert.equal(actual.length, 4202);
  assert.deepEqual(actual.slice(-2), [["Z", "tr-TR"], ["E", "en-US"]]);
});
for (const mode of ["output-limit", "cancel"] as const) it(`cleans up Western-language conversion after ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancel") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(c => c.name === "western-nested")!.sources.docx);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});

it("preserves the Turkish locale for downstream DOCX display casing", async () => {
  const sample = recorded.cases.find(c => c.name === "western-turkish")!;
  const output = await convert(sample.sources.docx, "docx", "command");
  const parts = readZipArchiveEntries(output), xml = decode(parts.get("word/document.xml"));
  assert.ok(xml.includes("Before idi istanbul after."));
  parts.set("word/document.xml", encode(xml.replaceAll("<w:rPr>", "<w:rPr><w:caps/>")));
  const files = new Map([["/caps.docx", createStoredZipArchive(Object.fromEntries(parts))]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/caps.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const glyphs = PdfDocument.load(files.get("/caps.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  assert.ok(glyphs.map(g => g.unicode).join("").includes("BEFORE İDİ İSTANBUL AFTER."));
});
it("keeps regional language IDs distinct and ignores unknown IDs", async () => {
  const source = String.raw`{\rtf1\lang1036 A\lang3084 B\lang2057 C\lang99999 D\lang-1 E\alang F}`;
  assert.deepEqual(languages(await convert(source, "docx", "sync"), "docx"), [
    ["A", "fr-FR"], ["B", "fr-CA"], ["C", "en-GB"], ["D", "en-GB"], ["E", "en-GB"], ["F", "en-GB"]
  ]);
});
