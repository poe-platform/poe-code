import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./odt-rtf-complex-cases.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement | undefined, name: string) => node?.attributes.find(a => a.localName === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/odt-rtf-complex/${name}.odt`, import.meta.url)));

async function convert(source: Uint8Array, route: "command" | "file" | "async" = "command") {
  const args = ["--headless", "--convert-to", "rtf", "/source.odt"];
  const original = source.slice();
  if (route === "async") {
    const files = new Map([["/source.odt", source]]), result = await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(source, original);
    return files.get("/source.rtf")!;
  }
  const fs = createMemoryFuseFileSystem();
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
  try {
    await writeFuseFile(fs, "/source.odt", source);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(e => decode(e.name)).sort(), ["source.odt", "source.rtf"]);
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

const ns = 'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0"';
function input(attributes: string, text = "idi İ ı é", placement = "character") {
  const style = (name: string, family: string, properties: string, parent = "") => `<style:style style:name="${name}" style:family="${family}" style:parent-style-name="${parent}"><style:text-properties ${properties}/></style:style>`;
  const selected = placement === "character" ? ' text:style-name="Child"' : placement === "direct" ? ' text:style-name="Direct"' : "";
  return createStoredZipArchive({
    "styles.xml": encode(`<office:document-styles ${ns}><office:styles>
      <style:default-style style:family="paragraph"><style:text-properties fo:font-family="Arial" fo:font-size="14pt" fo:font-weight="bold" fo:font-style="italic" fo:color="#123456" fo:language="fr" fo:country="FR" style:language-asian="ja" style:country-asian="JP" ${placement === "default" ? attributes : 'style:language-complex="hi" style:country-complex="IN"'}/></style:default-style>
      ${style("Parent", "text", attributes)}${style("Child", "text", "", "Parent")}
      ${style("Paragraph", "paragraph", attributes)}${style("ParagraphChild", "paragraph", "", "Paragraph")}
    </office:styles></office:document-styles>`),
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles>
      ${style("Direct", "text", attributes)}${style("Reset", "text", 'style:language-complex="hi" style:country-complex="IN"')}
    </office:automatic-styles><office:body><office:text><text:p${placement === "paragraph" ? ' text:style-name="ParagraphChild"' : ""}><text:span${selected}>${text}<text:span text:style-name="Reset"> reset </text:span>after<text:span text:style-name="Reset"/></text:span></text:p></office:text></office:body></office:document-content>`)
  });
}

for (const placement of ["direct", "character", "paragraph", "default"]) it(`retains complex-script ${placement} inheritance and nested resets`, async () => {
  assert.deepEqual(await inspect(await convert(input('style:language-complex="ar" style:country-complex="SA"', undefined, placement))), [[["idi İ ı é", "fr-FR", "ja-JP", "ar-SA"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-SA"]]]);
});

it("keeps complex-script locale across paged Unicode text without changing fonts, formatting or direction", async () => {
  const text = "é".repeat(8200) + "&amp;&lt;中Z";
  const baseline = decode(await convert(input('style:language-complex="hi" style:country-complex="IN"', text)));
  const output = await convert(input('style:language-complex="ar" style:country-complex="SA"', text));
  assert.deepEqual(await inspect(output), [[["é".repeat(8200) + "&<中Z", "fr-FR", "ja-JP", "ar-SA"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-SA"]]]);
  assert.equal(decode(output).replaceAll("\\alang1025", "\\alang1081"), baseline);
  assert.ok(decode(output).includes("\\lang1036 "));
  assert.ok(decode(output).includes("\\langfe1041 "));
  assert.ok(!decode(output).includes("\\rtlpar"));
});

for (const attributes of ['style:language-complex="ar"', 'style:language-complex="ar" style:country-complex="none"']) it(`maps an authored regionless complex-script language: ${attributes}`, async () => {
  assert.deepEqual(await inspect(await convert(input(attributes))), [[["idi İ ı é", "fr-FR", "ja-JP", "ar-SA"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-SA"]]]);
});

for (const tag of ["ks-Arab-IN", "ar-SA-u-nu-latn", "not_a_tag"]) it(`does not invent a transient ID for ${tag}`, async () => {
  const output = await convert(input(`style:rfc-language-tag-complex="${tag}"`));
  assert.deepEqual(await inspect(output), [[["idi İ ı é reset after", "fr-FR", "ja-JP", "hi-IN"]]]);
  assert.equal(decode(output).split("\\alang").length - 1, 1, "only the explicit Hindi reset has a mapped language");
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
  await writeFuseFile(fs, "/source.odt", source); await writeFuseFile(fs, "/source.rtf", previous);
  const limits = failure === "input" ? {maxInputBytes: 10} : failure === "output" ? {maxOutputBytes: 100} : {};
  const execution = runSofficeFileCli(["--convert-to", "rtf", "/source.odt"], {filesystem: fs, signal: controller.signal, limits,
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (failure === "cancel") await assert.rejects(execution, error => error === controller.signal.reason);
  else await assert.rejects(execution, {name: "RangeError", message: failure === "input" ? "Input byte limit exceeded" : "Output byte limit exceeded"});
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/source.odt"), source);
  assert.deepEqual(await readFuseFile(backing, "/source.rtf"), previous);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => decode(e.name)).sort(), ["source.odt", "source.rtf"]);
});

it("retains a complex-script language on otherwise unformatted Latin text", async () => {
  const source = createStoredZipArchive({
    "content.xml": encode(`<office:document-content ${ns}><office:automatic-styles><style:style style:name="Arabic" style:family="text"><style:text-properties style:language-complex="ar" style:country-complex="SA"/></style:style></office:automatic-styles><office:body><office:text><text:p>Before <text:span text:style-name="Arabic">Latin</text:span> after</text:p></office:text></office:body></office:document-content>`)
  });
  assert.deepEqual(await inspect(await convert(source)), [[["Before ", "en-US", "zh-CN", "hi-IN"], ["Latin", "en-US", "zh-CN", "ar-SA"], [" after", "en-US", "zh-CN", "hi-IN"]]]);
});

it("uses the resolved full complex-script tag without adding an inherited country", async () => {
  assert.deepEqual(await inspect(await convert(input('style:rfc-language-tag-complex="ar-EG" style:language-complex="ar" style:country-complex="SA"'))), [[["idi İ ı é", "fr-FR", "ja-JP", "ar-EG"], [" reset ", "fr-FR", "ja-JP", "hi-IN"], ["after", "fr-FR", "ja-JP", "ar-EG"]]]);
});
