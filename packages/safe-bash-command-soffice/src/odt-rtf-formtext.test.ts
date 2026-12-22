import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import {rtfTextSteps, type RtfTextStep} from "./rtf-text.js";
import references from "./fixtures/odt-rtf-formtext/expected.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string, extension = "odt") => new Uint8Array(readFileSync(new URL(`./fixtures/odt-rtf-formtext/${name}.${extension}`, import.meta.url)));
function inspect(output: Uint8Array) {
  const parser = rtfTextSteps(output.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  const runs: Extract<RtfTextStep, {kind: "text"}>[] = [];
  let step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = output[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") runs.push(event);
    step = parser.next(value);
  }
  return {runs, text: runs.map(run => run.value).join("")};
}
function fields(rtf: string) {
  const groups: string[] = [];
  let start = rtf.indexOf("{\\field");
  while (start >= 0) {
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    groups.push(rtf.slice(start, end));
    start = rtf.indexOf("{\\field", end);
  }
  return groups;
}
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function docxFields(bytes: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(bytes).get("word/document.xml"))))];
  return {fields: nodes.filter(node => node.localName === "textInput").length,
    data: nodes.filter(node => node.localName === "ffData").length,
    instructions: nodes.filter(node => node.localName === "instrText").map(node => node.text.trim()),
    text: nodes.filter(node => node.localName === "t").map(node => node.text).join("")};
}
async function convert(input: Uint8Array, route: "command" | "bytes" | "file" = "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.odt", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "rtf", "--outdir", "/output", "/input.odt"];
  let diagnostic = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.odt", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), original);
    return route === "bytes" ? files.get("/output/input.rtf")! : await readFuseFile(fs, "/output/input.rtf");
  } finally {await fs.destroy();}
}

// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: ODT -> RTF -> independent DOCX reread.
// Only editable text-field identity and current results are qualified. Names,
// default/help/status metadata are lost by the reference RTF exporter.
// LibreOffice d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1:
// XMLTextMarkImportContext.cxx InsertFieldmark; rtfexport.cxx WriteFormData.
// No live oracle runs in tests.
for (const reference of references) it(`retains recorded editable ODT text fields in RTF (${reference.name})`, async () => {
  const input = fixture(reference.name), recorded = fixture(reference.name, "rtf"), reread = fixture(reference.name, "reread.docx");
  for (const [bytes, hash] of [[input, reference.odtSHA256], [recorded, reference.rtfSHA256], [reread, reference.docxSHA256]] as const)
    assert.equal(createHash("sha256").update(bytes).digest("hex"), hash);
  assert.deepEqual(docxFields(reread), {fields: reference.fields, data: reference.fields,
    instructions: reference.results.map(() => "FORMTEXT"), text: reference.text});
  assert.deepEqual(fields(decode(recorded)).map(group => inspect(encode(group)).text), reference.results);
  const output = await convert(input), rtf = decode(output), groups = fields(rtf);
  assert.deepEqual(groups.map(group => inspect(encode(group)).text), reference.results);
  for (const group of groups) assert.ok(group.includes("\\fldinst FORMTEXT}"), group);
  assert.equal(inspect(output).text.split("\n").join(""), reference.text);
  for (const metadata of ["Recipient", "Default", "ffname", "ffdeftext", "ffhelptext", "ffstattext"]) assert.ok(!rtf.includes(metadata));
});
for (const route of ["bytes", "file"] as const) it(`retains paired fields through the ${route} API`, async () => {
  assert.deepEqual(fields(decode(await convert(fixture("pair"), route))).map(group => inspect(encode(group)).text), ["Alex", "Sam"]);
});
it("keeps the second field unchanged when editing and reopening only the first", async () => {
  const rtf = decode(await convert(fixture("pair"))), groups = fields(rtf);
  assert.equal(groups.length, 2);
  const edited = rtf.replace(groups[0]!, groups[0]!.replace("Alex", "Ada"));
  assert.equal(fields(edited)[1], groups[1]);
  for (const [source, results] of [[rtf, ["Alex", "Sam"]], [edited, ["Ada", "Sam"]]] as const) {
    assert.deepEqual(fields(source).map(group => inspect(encode(group)).text), results);
    const files = new Map([["/input.rtf", encode(source)]]);
    const result = await runSofficeCli(["--convert-to", "docx", "/input.rtf"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(docxFields(files.get("/input.docx")!), {fields: 2, data: 2, instructions: ["FORMTEXT", "FORMTEXT"],
      text: `Before ${results[0]} / ${results[1]} AfterUnchanged ordinary text.`});
  }
});
const field = (body: string, type = "FORMTEXT") => `<field:fieldmark-start field:type="vnd.oasis.opendocument.field.${type}"/><field:fieldmark-separator/>${body}<field:fieldmark-end/>`;
function document(body: string) {
  return createStoredZipArchive({"content.xml": encode(`<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:field="urn:openoffice:names:experimental:ooo-ms-interop:xmlns:field:1.0" xmlns:style="urn:oasis:names:tc:opendocument:xmlns:style:1.0" xmlns:fo="urn:oasis:names:tc:opendocument:xmlns:xsl-fo-compatible:1.0" xmlns:xlink="http://www.w3.org/1999/xlink" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0"><office:automatic-styles><style:style style:name="Bold" style:family="text"><style:text-properties fo:font-weight="bold"/></style:style></office:automatic-styles><office:body><office:text>${body}</office:text></office:body></office:document-content>`)});
}
it("retains adjacent and empty fields, split formatting, tabs and escaped chunked results", async () => {
  const value = "x".repeat(16383) + "🚀 {value} \\ &amp;";
  const output = await convert(document(`<text:p>${field("")}Before ${field(`<text:span text:style-name="Bold">${value}</text:span><text:tab/>tail`)}${field("")}${field("Other")} After${field("")}</text:p><text:p>${field("")}</text:p>`));
  const result = fields(decode(output));
  assert.deepEqual(result.map(group => inspect(encode(group)).text), ["", value.replace("&amp;", "&") + "\ttail", "", "Other", "", ""]);
  assert.equal(inspect(encode(result[1]!)).runs.filter(run => run.bold).map(run => run.value).join(""), value.replace("&amp;", "&"));
});
it("leaves unsupported fieldmark types as ordinary text", async () => {
  const output = await convert(document(`<text:p>${field("Visible", "UNKNOWN")}${field("Other", "FORMTEXT-extra")}</text:p>`));
  assert.deepEqual(fields(decode(output)), []);
  assert.equal(inspect(output).text, "VisibleOther\n");
});
it("keeps field boundaries inside hyperlinks and table cells", async () => {
  const output = await convert(document(`<text:p><text:a xlink:href="https://example.com">Before ${field("Alex")} After</text:a></text:p><table:table><table:table-row><table:table-cell><text:p>${field("Sam")}${field("")}</text:p></table:table-cell></table:table-row></table:table>`));
  const rtf = decode(output);
  assert.ok(rtf.includes("HYPERLINK"));
  assert.ok(rtf.includes("\\trowd"));
  const paletteStart = rtf.indexOf("{\\colortbl"), palette = rtf.slice(paletteStart, rtf.indexOf("}", paletteStart) + 1);
  assert.deepEqual(fields(rtf).filter(group => group.includes("\\fldinst FORMTEXT}")).map(group => inspect(encode(`{\\rtf1${palette}${group}}`)).text), ["Alex", "Sam", ""]);
  assert.ok(inspect(output).text.startsWith("Before Alex After\n"));
});
for (const mode of ["storage", "cancel", "publish", "budget"] as const) it(`keeps RTF output atomic and cleans scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = fixture("pair"), saved = encode("previous RTF"), failure = new Error("field write failed");
  const baseline = await convert(input, "bytes");
  let injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("\\fldinst FORMTEXT")) {
      injected = true;
      if (mode === "storage") throw failure;
      if (mode === "cancel") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "publish") controller.abort(failure); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.odt", input); await writeFuseFile(fs, "/input.rtf", saved);
    const pending = runSofficeFileCli(["--convert-to", "rtf", "/input.odt"], {filesystem, signal: controller.signal,
      ...(mode === "budget" ? {limits: {maxOutputBytes: baseline.length - 1}} : {}),
      stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel" || mode === "publish") await assert.rejects(pending, error => error === failure);
    else if (mode === "budget") await assert.rejects(pending, {name: "RangeError", message: "Output byte limit exceeded"});
    else {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(failure.message), diagnostic);}
    assert.ok(injected);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.odt", "input.rtf"]);
  } finally {await fs.destroy();}
});
