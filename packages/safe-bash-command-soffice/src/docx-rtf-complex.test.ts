import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./docx-rtf-complex-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-rtf-complex/${name}.docx`, import.meta.url)));

async function convert(source: Uint8Array, route: "command" | "file" | "async" = "command") {
  const args = ["--headless", "--convert-to", "rtf", "/source.docx"];
  const original = source.slice();
  if (route === "async") {
    const files = new Map([["/source.docx", source]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(source, original);
    return files.get("/source.rtf")!;
  }
  const fs = createMemoryFuseFileSystem();
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/source.docx", source);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.docx", "source.rtf"]);
    return await readFuseFile(fs, "/source.rtf");
  } finally {await fs.destroy();}
}

async function inspect(output: Uint8Array) {
  const files = new Map([["/output.rtf", output]]);
  const result = await runSofficeCli(["--convert-to", "docx", "/output.rtf"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const root = parseXml(decode(readZipArchiveEntries(files.get("/output.docx")!).get("word/document.xml")));
  return [...elements(root)].filter(node => node.localName === "p").map(paragraph => {
    const runs: string[][] = [];
    for (const run of paragraph.children.filter(node => node.localName === "r")) {
      const properties = run.children.find(node => node.localName === "rPr");
      const language = properties?.children.find(node => node.localName === "lang");
      const languages = [attr(language, "val") ?? "en-US", attr(language, "eastAsia") ?? "zh-CN", attr(language, "bidi") ?? "hi-IN"];
      for (const text of run.children.filter(node => node.localName === "t")) {
        if (runs.at(-1)?.slice(1).join("|") === languages.join("|")) runs.at(-1)![0] += text.text;
        else runs.push([text.text, ...languages]);
      }
    }
    return runs;
  });
}

for (const sample of reference.cases) it(`preserves recorded complex-script RTF language: ${sample.name}`, async () => {
  const source = fixture(sample.name);
  assert.equal(createHash("sha256").update(source).digest("hex"), sample.sha256);
  const output = await convert(source);
  assert.deepEqual(await inspect(output), sample.runs);
  assert.ok(decode(output).includes("Arial;"), "retain the source font, including named language styles");
  assert.ok(!decode(output).includes("Liberation Serif;"));
});

for (const route of ["file", "async"] as const) it(`exposes scoped complex-script language through ${route}`, async () => {
  const sample = reference.cases.find(row => row.name === "complex-ar-SA-nested")!;
  assert.deepEqual(await inspect(await convert(fixture(sample.name), route)), sample.runs);
});

function input(language: string, placement: string, text = "idi İ ı é", table = false) {
  const lang = (tag: string) => `<w:lang w:val="fr-FR" w:eastAsia="ja-JP" w:bidi="${tag}"/>`;
  const selected = placement === "character" ? '<w:rStyle w:val="Child"/>' : placement === "direct" ? lang(language) : "";
  const run = (value: string, properties: string) => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${value}</w:t></w:r>`;
  const paragraph = `<w:p>${placement === "paragraph" ? '<w:pPr><w:pStyle w:val="ParagraphChild"/></w:pPr>' : ""}${run(text, selected)}${run(" reset ", (placement === "character" ? selected : "") + lang("hi-IN"))}${run("after", selected)}</w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${table ? `<w:tbl><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>` : paragraph}</w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings ${ns}><w:themeFontLang w:val="de-DE" w:eastAsia="ko-KR" w:bidi="he-IL"/></w:settings>`),
    "word/styles.xml": encode(`<w:styles ${ns}>
      <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/>${lang(placement === "default" ? language : "hi-IN")}</w:rPr></w:rPrDefault></w:docDefaults>
      <w:style w:type="character" w:styleId="Parent"><w:rPr>${lang(language)}</w:rPr></w:style>
      <w:style w:type="character" w:styleId="Child"><w:basedOn w:val="Parent"/></w:style>
      <w:style w:type="paragraph" w:styleId="Paragraph"><w:rPr>${lang(language)}</w:rPr></w:style>
      <w:style w:type="paragraph" w:styleId="ParagraphChild"><w:basedOn w:val="Paragraph"/></w:style>
    </w:styles>`)
  });
}

for (const placement of ["direct", "character", "paragraph", "default"]) it(`retains complex-script ${placement} inheritance and reset independently of the other channels`, async () => {
  assert.deepEqual(await inspect(await convert(input("ar-SA", placement))), [[["idi İ ı é", "fr-FR", "ja-JP", "ar-SA"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-SA"]]]);
});

it("keeps scoped complex-script languages across paged Unicode text", async () => {
  const text = "é".repeat(8200);
  assert.deepEqual(await inspect(await convert(input("ar", "character", text))), [[[text, "fr-FR", "ja-JP", "ar-SA"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-SA"]]]);
});

it("writes complex-script controls in table-cell run groups", async () => {
  const output = decode(await convert(input("ar", "character", "before", true)));
  assert.ok(output.includes("\\intbl"));
  assert.equal(output.split("\\rtlch\\alang1025\\ltrch\\loch").length - 1, 2);
  assert.equal(output.split("\\rtlch\\alang1081\\ltrch\\loch").length - 1, 1);
  assert.ok(output.includes(" before}"));
  assert.ok(output.includes("  reset }"));
  assert.ok(output.includes(" after}"));
});

for (const tag of ["ks-Arab-IN", "ar-SA-u-nu-latn", "not_a_tag"]) it(`does not invent an RTF language ID for ${tag}`, async () => {
  assert.deepEqual(await inspect(await convert(input(tag, "direct"))), [[["idi İ ı é reset after", "fr-FR", "ja-JP", "hi-IN"]]]);
});

for (const failure of ["input", "output", "cancel"] as const) it(`keeps complex-script-language output atomic and releases scratch storage on ${failure}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  t.after(() => backing.destroy());
  const source = fixture("complex-ar-SA-nested"), previous = encode("previous output");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (failure === "cancel") controller.abort(); return backing.publish!(...args);}
  };
  await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.rtf", previous);
  const limits = failure === "input" ? {maxInputBytes: 10} : failure === "output" ? {maxOutputBytes: 100} : {};
  let stderr = "";
  const execution = runSofficeFileCli(["--convert-to", "rtf", "/source.docx"], {filesystem: fs, signal: controller.signal, limits,
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
  });
  if (failure === "cancel") await assert.rejects(execution, error => error === controller.signal.reason);
  else if (failure === "input") await assert.rejects(execution, {name: "RangeError", message: "Input byte limit exceeded"});
  else {
    assert.notEqual((await execution).exitCode, 0);
    assert.ok(stderr.includes(`${failure}Bytes limit exceeded`), stderr);
  }
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/source.docx"), source);
  assert.deepEqual(await readFuseFile(backing, "/source.rtf"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["source.docx", "source.rtf"]);
});

it("keeps explicit Egyptian Arabic distinct from bare Arabic", async () => {
  assert.deepEqual(await inspect(await convert(input("ar-EG", "direct"))), [[["idi İ ı é", "fr-FR", "ja-JP", "ar-EG"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-EG"]]]);
});

it("changes only complex-script language controls, preserving text, fonts and direction", async () => {
  const before = decode(await convert(input("hi-IN", "character")));
  const after = decode(await convert(input("ar-SA", "character")));
  assert.equal(after.replaceAll("\\alang1025", "\\alang1081"), before);
  assert.ok(!after.includes("\\rtlpar"));
});
