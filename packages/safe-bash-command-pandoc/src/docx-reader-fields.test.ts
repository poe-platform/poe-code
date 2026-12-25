import "safe-bash-docx-engine";
import {expect, it, vi} from "vitest";
import {createCompressionCodec} from "@poe-code/compression";
import {createZipCodec, type ZipLimits} from "@poe-code/office-package/zip";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createPandocCommand} from "./command.js";
import {convert, convertToOutput, readDocument} from "./engine.js";

const encode = (text: string) => new TextEncoder().encode(text);
const run = (text: string, properties = "") => `<w:r><w:rPr>${properties}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
const marker = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const instruction = (text: string) => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
const target = "https://example.org/review?a=1&b=2";
const label = [{t: "Strong", c: [{t: "Str", c: "Review"}, {t: "Space"}, {t: "Str", c: "link"}]}];
const link = {t: "Link", c: [["", [], []], label, [target, ""]]};
const field = (code = instruction(' HYPERLINK "https://example.org/review?a=1&amp;b=2" ')) =>
  marker("begin") + code + marker("separate") + run("Review link", "<w:b/>") + marker("end");

async function documentWithBody(body: string, strict = false) {
  const w = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const r = strict ? "http://purl.oclc.org/ooxml/officeDocument/relationships" : "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const rels = "http://schemas.openxmlformats.org/package/2006/relationships";
  const parts = {
    "[Content_Types].xml": '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels": `<Relationships xmlns="${rels}"><Relationship Id="doc" Type="${r}/officeDocument" Target="word/document.xml"/></Relationships>`,
    "word/document.xml": `<w:document xmlns:w="${w}" xmlns:r="${r}"><w:body>${body}</w:body></w:document>`,
    "word/_rels/document.xml.rels": `<Relationships xmlns="${rels}"><Relationship Id="link" Type="${r}/hyperlink" Target="https://example.org/review?a=1&amp;b=2" TargetMode="External"/></Relationships>`
  };
  const limits: ZipLimits = {maxArchiveBytes: 1e6, maxEntryBytes: 1e6, maxTotalBytes: 1e6, maxMembers: 100,
    maxPathBytes: 1024, maxDepth: 32, maxPaxBytes: 65535, maxTextBytes: 65535, chunkSize: 4096};
  const signal = new AbortController().signal;
  const codec = createZipCodec({compression: createCompressionCodec(), yieldTurn: async () => {}, fail(message) {throw new Error(message);}});
  const entries = await Promise.all(Object.entries(parts).map(([name, text]) => codec.makeZipEntry(name, encode(text),
    {modified: new Date("2000-01-01T00:00:00Z"), mode: 0o644, directory: false, symlink: false, compression: "store"}, limits, signal)));
  return codec.writeZipArchive({entries, comment: new Uint8Array()}, limits, signal);
}

it.each(["whole", "split", "relationship"])("reads %s HYPERLINK instructions through the command with exact formatted JSON", async mode => {
  const code = mode === "split" ? instruction(" HYPERLI") + instruction('NK "https://example.org/review?a=1&amp;') + instruction('b=2" ') : undefined;
  const content = mode === "relationship" ? `<w:hyperlink r:id="link">${run("Review link", "<w:b/>")}</w:hyperlink>` : field(code);
  const bytes = await documentWithBody(`<w:p>${run("Before ")}${content}${run(" after.")}</w:p>`);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  let stderr = "";
  const status = await createPandocCommand().execute({command: "pandoc", args: ["-f", "docx", "-t", "json", "/input.docx", "--fail-if-warnings", "-o", "/output.json"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(status.exitCode, stderr).toBe(0);
  expect(stderr).toBe("");
  expect(JSON.parse(new TextDecoder().decode(await readFuseFile(fs, "/output.json")))).toEqual({
    "pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c: [
      {t: "Str", c: "Before"}, {t: "Space"}, link, {t: "Space"}, {t: "Str", c: "after."}
    ]}]
  });
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each([false, true])("preserves rich field results in table cells, controls and adjacent relationship links (strict=%s)", async strict => {
  const rich = run("Review", "<w:b/>") + run(" ") + run("link", "<w:i/>");
  const code = field().replace(run("Review link", "<w:b/>"), `<w:sdt><w:sdtContent>${rich}</w:sdtContent></w:sdt>`);
  const body = (content: string) => '<w:tbl><w:tblGrid><w:gridCol w:w="9360"/></w:tblGrid><w:tr><w:tc><w:p>' +
    `${content}<w:hyperlink r:id="link">${rich}</w:hyperlink></w:p></w:tc></w:tr></w:tbl>`;
  expect((await readDocument({bytes: await documentWithBody(body(code), strict)}, {from: "docx"}, {})).blocks).toEqual(
    (await readDocument({bytes: await documentWithBody(body(`<w:hyperlink r:id="link">${rich}</w:hyperlink>`), strict)}, {from: "docx"}, {})).blocks
  );
});

it.each([false, true])("preserves namespace-qualified hyperlink tooltips in JSON, HTML and Markdown (strict=%s)", async strict => {
  const w = strict ? "http://purl.oclc.org/ooxml/wordprocessingml/main" : "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const cases = [
    {attributes: 'r:id="link" w:tooltip="Title"', url: target, title: "Title", html: "Title"},
    {attributes: `r:id="link" xmlns:word="${w}" word:tooltip="café 東京 &amp; &quot;quoted&quot; &amp;amp;"`,
      url: target, title: 'café 東京 & "quoted" &amp;', html: "café 東京 &amp; &quot;quoted&quot; &amp;amp;"},
    {attributes: 'w:anchor="target" w:tooltip="Bookmark"', url: "#target", title: "Bookmark", html: "Bookmark"},
    {attributes: 'r:id="link"', url: target, title: "", html: ""},
    {attributes: 'w:anchor="target" w:tooltip=""', url: "#target", title: "", html: ""},
    {attributes: 'r:id="link" xmlns:other="urn:other" other:tooltip="Ignore" tooltip="Ignore"', url: target, title: "", html: ""}
  ];
  const bytes = await documentWithBody(cases.map(({attributes}) => `<w:p><w:hyperlink ${attributes}>${run("link")}</w:hyperlink></w:p>`).join(""), strict);
  const json = await convert([{bytes}], {from: "docx", to: "json"}, {});
  if (json.kind !== "text") throw new Error("Expected JSON");
  const expected = cases.map(({url, title}) => ({t: "Para", c: [
    {t: "Link", c: [["", [], []], [{t: "Str", c: "link"}], [url, title]]}
  ]}));
  expect(JSON.parse(json.text).blocks).toEqual(expected);
  const html = await convert([{bytes}], {from: "docx", to: "html"}, {});
  if (html.kind !== "text") throw new Error("Expected HTML");
  expect(html.text.trim()).toBe(cases.map(({url, title, html}) =>
    `<p><a href="${url.replaceAll("&", "&amp;")}"${title ? ` title="${html}"` : ""}>link</a></p>`).join("\n"));
  const markdown = await convert([{bytes}], {from: "docx", to: "markdown"}, {});
  if (markdown.kind !== "text") throw new Error("Expected Markdown");
  expect((await readDocument({bytes: encode(markdown.text)}, {from: "markdown"}, {})).blocks).toEqual(expected);
});

it("decodes XML entities exactly once and retains Unicode targets", async () => {
  const bytes = await documentWithBody(`<w:p>${field(instruction('HYPERLINK "https://example.org/é?a=1&amp;amp;b=2&#x23;frag"'))}</w:p>`);
  expect((await readDocument({bytes}, {from: "docx"}, {})).blocks).toEqual([
    {t: "Para", c: [{t: "Link", c: [["", [], []], label, ["https://example.org/é?a=1&amp;b=2#frag", ""]]}]}
  ]);
});

it("retains other fields as cached text without evaluating instructions or fetching resources", async () => {
  const bytes = await documentWithBody(`<w:p>${field(instruction('INCLUDETEXT "https://example.org/private"'))}</w:p>`);
  const resolve = vi.fn(async () => {throw new Error("Do not evaluate fields");});
  expect((await readDocument({bytes}, {from: "docx"}, {resources: {resolve}})).blocks).toEqual([
    {t: "Para", c: label}
  ]);
  expect(resolve).not.toHaveBeenCalled();
});

it("keeps same-run field boundaries, adjacent fields, and formatted results in reading order without resolving targets", async () => {
  const sameRun = '<w:r><w:t>before</w:t><w:fldChar w:fldCharType="begin"/>' +
    '<w:instrText>hyperlink https://example.org/review?a=1&amp;b=2</w:instrText><w:fldChar w:fldCharType="separate"/>' +
    '<w:t>label</w:t><w:fldChar w:fldCharType="end"/><w:t>after</w:t></w:r>';
  const bytes = await documentWithBody(`<w:p>${sameRun}${field()}${field()}</w:p>`);
  const original = bytes.slice(), resolve = vi.fn(async () => {throw new Error("Do not fetch links");});
  expect((await readDocument({bytes}, {from: "docx"}, {resources: {resolve}})).blocks).toEqual([{t: "Para", c: [
    {t: "Str", c: "before"}, {t: "Link", c: [["", [], []], [{t: "Str", c: "label"}], [target, ""]]},
    {t: "Str", c: "after"}, link, link
  ]}]);
  expect(resolve).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});

it.each([
  ["missing end", marker("begin") + instruction('HYPERLINK "https://example.org"') + marker("separate") + run("label")],
  ["missing begin", instruction('HYPERLINK "https://example.org"') + marker("separate") + run("label") + marker("end")],
  ["missing separator", marker("begin") + instruction('HYPERLINK "https://example.org"') + run("label") + marker("end")],
  ["repeated separator", field().replace(marker("end"), marker("separate") + marker("end"))],
  ["unknown marker", marker("unknown")],
  ["nested field", marker("begin") + field() + marker("end")],
  ["instruction in result", field().replace(marker("end"), instruction("extra") + marker("end"))],
  ["text in instruction", field(run("hidden") + instruction('HYPERLINK "https://example.org"'))],
  ["unclosed quote", field(instruction('HYPERLINK "https://example.org'))],
  ["extra argument", field(instruction('HYPERLINK "https://example.org" extra'))],
  ["switch", field(instruction('HYPERLINK "https://example.org" \\l "anchor"'))],
  ["quoted field name", field(instruction('"HYPERLINK" "https://example.org"'))],
  ["empty target", field(instruction('HYPERLINK ""'))]
])("rejects %s explicitly without replacing command output", async (_name, content) => {
  const bytes = await documentWithBody(`<w:p>${content}</w:p>`), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", bytes);
  await writeFuseFile(fs, "/output.json", encode("KEEP"));
  let stderr = "";
  const status = await createPandocCommand().execute({command: "pandoc", args: ["-f", "docx", "-t", "json", "/input.docx", "-o", "/output.json"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
  });
  expect(status.exitCode).not.toBe(0);
  expect(stderr).toContain("E_");
  expect(await readFuseFile(fs, "/output.json")).toEqual(encode("KEEP"));
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(bytes));
});

it.each(["work", "retainedBytes", "xmlDepth", "xmlNodes", "outputBytes", "cancel"] as const)("keeps field conversion bounded and atomic on %s failure", async mode => {
  const bytes = await documentWithBody(`<w:p>${field()}</w:p>`.repeat(30));
  const original = bytes.slice(), controller = new AbortController(), write = vi.fn(async () => {});
  const yieldTurn = vi.fn(async () => {controller.abort();});
  await expect(convertToOutput([{bytes}], {from: "docx", to: "json"}, {
    limits: mode === "cancel" ? {} : {[mode]: 1}, signal: controller.signal,
    ...(mode === "cancel" ? {yield: yieldTurn} : {}), output: {write, async close() {}, async abort() {}}
  })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
  if (mode === "cancel") expect(yieldTurn).toHaveBeenCalled();
  expect(write).not.toHaveBeenCalled();
  expect(bytes).toEqual(original);
});
