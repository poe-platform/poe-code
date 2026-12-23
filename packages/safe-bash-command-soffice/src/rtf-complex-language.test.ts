import assert from "node:assert/strict";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-complex-language-cases.json" with {type: "json"};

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
type Languages = [string, string, string];
function languages(bytes: Uint8Array, format: Format) {
  const zip = readZipArchiveEntries(bytes);
  const root = parseXml(decode(zip.get(format === "docx" ? "word/document.xml" : "content.xml")), {retainContent: true});
  const chars: [string, ...Languages][] = [];
  const defaults = [...recorded.defaults] as Languages;
  if (format === "docx") {
    const styles = parseXml(decode(zip.get("word/styles.xml")) || "<styles/>");
    const language = styles.children.find(n => n.name === "w:docDefaults")?.children.find(n => n.name === "w:rPrDefault")?.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:lang");
    const names = ["w:val", "w:eastAsia", "w:bidi"];
    for (const [i, name] of names.entries()) defaults[i] = attr(language, name) ?? defaults[i]!;
    for (const p of [...elements(root)].filter(n => n.name === "w:p")) {
      assert.notEqual(attr(p.children.find(n => n.name === "w:pPr")?.children.find(n => n.name === "w:bidi"), "w:val"), "1");
      for (const run of [...elements(p)].filter(n => n.name === "w:r")) {
        const language = run.children.find(n => n.name === "w:rPr")?.children.find(n => n.name === "w:lang");
        const state = names.map((name, i) => attr(language, name) ?? defaults[i]) as Languages;
        for (const text of [...elements(run)].filter(n => n.name === "w:t")) for (const c of text.text) chars.push([c, ...state]);
      }
    }
  } else {
    const nodes = [...elements(parseXml(decode(zip.get("styles.xml")) || "<styles/>")), ...elements(root)];
    const styles = new Map(nodes.filter(n => n.name === "style:style").map(n => [attr(n, "style:name"), n]));
    function apply(style: XmlElement | undefined, inherited: Languages): Languages {
      const parent = styles.get(attr(style, "style:parent-style-name"));
      if (parent) inherited = apply(parent, inherited);
      const properties = style?.children.find(n => n.name === "style:text-properties");
      return [["fo:", ""], ["style:", "-asian"], ["style:", "-complex"]].map(([prefix, suffix], i) => {
        const [language, country] = inherited[i]!.split("-");
        return `${attr(properties, `${prefix}language${suffix}`) ?? language}-${attr(properties, `${prefix}country${suffix}`) ?? country}`;
      }) as Languages;
    }
    const base = apply(nodes.find(n => n.name === "style:default-style" && attr(n, "style:family") === "paragraph"), defaults);
    function walk(node: XmlElement, state: Languages) {
      state = apply(styles.get(attr(node, "text:style-name")), state);
      if (node.name === "text:s") {for (const c of " ".repeat(Number(attr(node, "text:c") ?? 1))) chars.push([c, ...state]); return;}
      for (const part of node.content) {
        if (part.kind === "element") walk(part, state);
        else if (part.kind === "text") for (const c of part.text) chars.push([c, ...state]);
      }
    }
    for (const p of [...elements(root)].filter(n => n.name === "text:p")) {
      assert.notEqual(attr(styles.get(attr(p, "text:style-name"))?.children.find(n => n.name === "style:paragraph-properties"), "style:writing-mode"), "rl-tb");
      walk(p, base);
    }
  }
  return chars;
}
function check(output: Uint8Array, format: Format, sample: typeof recorded.cases[number]) {
  assert.deepEqual(languages(output, format), sample.runs.flatMap(([text, ...state]) => [...text!].map(c => [c, ...state])));
  if (sample.name === "complex-plain") {
    const zip = readZipArchiveEntries(output);
    const xml = decode(zip.get(format === "docx" ? "word/document.xml" : "content.xml"));
    assert.ok(xml.includes(format === "docx" ? 'w:bidi="hi-IN"' : 'style:language-complex="hi"'), "PLAIN explicitly resets an authored complex language");
  }
}

// Retained and buffered DOCX writers differ; all ODT wrappers share one writer.
for (const route of ["command", "sync"] as const) for (const sample of recorded.cases)
for (const format of (route === "command" ? ["docx", "odt"] : ["docx"]) as Format[])
it(`retains scoped RTF complex language: ${sample.name} to ${format} (${route})`, async () => {
  check(await convert(sample.sources[format], format, route), format, sample);
});
for (const route of ["file", "async"] as const) it(`exposes scoped RTF complex language through ${route}`, async () => {
  const sample = recorded.cases.find(c => c.name === "complex-nested")!;
  check(await convert(sample.sources.docx, "docx", route), "docx", sample);
});
for (const format of ["docx", "odt"] as const) it(`changes only complex-language metadata in ${format}`, async () => {
  const arabic = recorded.cases.find(c => c.name === "complex-arabic")!;
  const hebrew = recorded.cases.find(c => c.name === "complex-hebrew")!;
  const before = readZipArchiveEntries(await convert(arabic.sources[format], format, "command"));
  const after = readZipArchiveEntries(await convert(hebrew.sources[format], format, "command"));
  assert.deepEqual([...before.keys()].sort(), [...after.keys()].sort());
  for (const [name, bytes] of before) {
    if (name === "word/document.xml") assert.equal(decode(after.get(name)), decode(bytes).replaceAll('w:bidi="ar-SA"', 'w:bidi="he-IL"'));
    else if (name === "content.xml") assert.equal(decode(after.get(name)), decode(bytes).replaceAll('style:language-complex="ar"', 'style:language-complex="he"').replaceAll('style:country-complex="SA"', 'style:country-complex="IL"'));
    else assert.deepEqual(after.get(name), bytes, name);
  }
});
for (const route of ["command", "sync"] as const) it(`restores language selectors and leaves other channels independent (${route})`, async () => {
  const source = String.raw`{\rtf1\lang1036\langfe2052\rtlch\lang1025 A{\ltrch\alang1031 B}C{\alang1037 D}E{\plain F}G\ltrch H}`;
  assert.deepEqual(languages(await convert(source, "docx", route), "docx"), [
    ["A", "fr-FR", "zh-CN", "ar-SA"], ["B", "de-DE", "zh-CN", "ar-SA"],
    ["C", "fr-FR", "zh-CN", "ar-SA"], ["D", "fr-FR", "zh-CN", "he-IL"],
    ["E", "fr-FR", "zh-CN", "ar-SA"], ["F", "en-US", "zh-CN", "hi-IN"],
    ["G", "fr-FR", "zh-CN", "ar-SA"], ["H", "fr-FR", "zh-CN", "ar-SA"]
  ]);
});
it("restores complex language across paged text, deep groups and hidden destinations", async () => {
  const value = "Sample".repeat(800);
  const source = String.raw`{\rtf1\rtlch\lang1025\ltrch ` + "{".repeat(260)
    + String.raw`\rtlch\alang1037\ltrch ` + value + "}".repeat(260)
    + String.raw`{\*\unknown\rtlch\lang1081 HIDDEN}Z{\rtlch\lang1081 I}\plain E}`;
  const actual = languages(await convert(source, "docx", "command"), "docx");
  assert.equal(actual.map(([c]) => c).join(""), value + "ZIE");
  assert.ok(actual.slice(0, -3).every(([, west, asian, complex]) => west === "en-US" && asian === "zh-CN" && complex === "he-IL"));
  assert.deepEqual(actual.slice(-3), [["Z", "en-US", "zh-CN", "ar-SA"], ["I", "en-US", "zh-CN", "hi-IN"], ["E", "en-US", "zh-CN", "hi-IN"]]);
});
it("ignores missing, unsupported and out-of-range complex language IDs", async () => {
  const source = String.raw`{\rtf1\rtlch\lang1025 A\lang B\lang-1 C\lang999999999999999999999 D\lang9999 E}`;
  assert.deepEqual(languages(await convert(source, "docx", "command"), "docx"), [..."ABCDE"].map(c => [c, "en-US", "zh-CN", "ar-SA"]));
});
for (const format of ["docx", "odt"] as const) it(`keeps regional complex language IDs distinct in ${format}`, async () => {
  const source = String.raw`{\rtf1\rtlch\lang1025 A\alang2049 B\lang1037 C\lang1081 D}`;
  assert.deepEqual(languages(await convert(source, format, "command"), format), [
    ["A", "en-US", "zh-CN", "ar-SA"], ["B", "en-US", "zh-CN", "ar-IQ"],
    ["C", "en-US", "zh-CN", "he-IL"], ["D", "en-US", "zh-CN", "hi-IN"]
  ]);
});
for (const mode of ["output-limit", "cancel"] as const) it(`cleans up complex-language conversion after ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), previous = encode("previous output"), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {const result = await backing.read(...args); if (mode === "cancel") controller.abort(); return result;}
  };
  const input = encode(recorded.cases.find(c => c.name === "complex-nested")!.sources.docx);
  await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
  await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 10} : {}, ...sinks}), error => mode === "cancel" ? error === controller.signal.reason : error instanceof RangeError);
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual(await readFuseFile(backing, "/input.docx"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
