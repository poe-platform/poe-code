import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-hyperlink/source.docx", import.meta.url)));
const target = "https://example.test/report?q=alpha#details";
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.localName === name)?.value;
function* elements(root: XmlElement): Generator<XmlElement> {yield root; for (const child of root.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.localName === "s") return " ".repeat(Number(attr(node, "c") ?? 1));
  if (node.localName === "tab") return "\t";
  if (node.localName === "line-break") return "\n";
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const parts = readZipArchiveEntries(output), header = new DataView(output.buffer, output.byteOffset);
  assert.equal(decode(parts.get("mimetype")), "application/vnd.oasis.opendocument.text");
  assert.equal(header.getUint16(8, true), 0);
  assert.equal(header.getUint16(28, true), 0);
  assert.equal(decode(output.subarray(30, 38)), "mimetype");
  const content = [...elements(parseXml(decode(parts.get("content.xml")), {retainContent: true}))];
  const styles = [...elements(parseXml(decode(parts.get("styles.xml"))))];
  const manifest = [...elements(parseXml(decode(parts.get("META-INF/manifest.xml"))))];
  for (const node of manifest.filter(node => node.localName === "file-entry")) {
    const path = attr(node, "full-path")!;
    if (path !== "/") assert.ok(parts.has(path), path);
  }
  for (const node of [...content, ...styles]) {
    const name = attr(node, "style-name");
    if (name) assert.ok([...content, ...styles].some(style => attr(style, "name") === name), name);
  }
  for (const link of content.filter(node => node.localName === "a")) {
    assert.equal(link.namespace, "urn:oasis:names:tc:opendocument:xmlns:text:1.0");
    assert.equal(attr(link, "type"), "simple");
    assert.equal(link.attributes.find(attribute => attribute.localName === "href")?.namespace, "http://www.w3.org/1999/xlink");
    // An explicit common style prevents readers from adding blue/underlined defaults.
    const name = attr(link, "style-name");
    assert.ok(name);
    assert.equal(attr(link, "visited-style-name"), name);
    assert.ok(styles.some(node => node.localName === "style" && attr(node, "name") === name && attr(node, "family") === "text"));
  }
  return content;
}

for (const route of ["async", "file", "command"] as const) it(`preserves the supplied external hyperlink in ODT (${route})`, async () => {
  const fs = createMemoryFuseFileSystem(), saved = encode("previous"), original = input.slice();
  const files = new Map([["/source.docx", input], ["/source.odt", saved]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", saved);
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  // Recorded @matbee/libreoffice-converter 2.7.2 WASM: this exact label and URL.
  assert.deepEqual(content.filter(node => node.localName === "a").map(node => ({text: text(node), href: attr(node, "href")})), [{text: "Open report", href: target}]);
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), ["BODY marker", "Open report"]);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

function document(body: string, uri = target) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode(`<Relationships><Relationship Id="link" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${escape(uri)}"/><Relationship Id="other" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" TargetMode="External" Target="${target}"/></Relationships>`)
  });
}
it("keeps escaped destinations, mixed styles and whitespace inside exactly the linked runs", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {throw new Error("Must not fetch hyperlinks");});
  const uri = 'https://example.test/é?q=1&literal=&amp;&quote="<>#details';
  const source = document('<w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:hyperlink r:id="link"><w:r><w:rPr><w:b/><w:color w:val="123456"/></w:rPr><w:t xml:space="preserve">Read  </w:t></w:r><w:r><w:rPr><w:i/><w:u w:val="double"/></w:rPr><w:t>café</w:t><w:tab/><w:t>report</w:t><w:br/><w:t>next</w:t></w:r></w:hyperlink><w:hyperlink r:id="other"><w:r><w:t>Other</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> after.</w:t></w:r><w:hyperlink w:anchor="bookmark"><w:r><w:t>Internal</w:t></w:r></w:hyperlink><w:hyperlink r:id="missing"><w:r><w:t>Missing</w:t></w:r></w:hyperlink><w:hyperlink r:id="link"/></w:p>', uri);
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt:writer8", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!);
  const links = content.filter(node => node.localName === "a");
  assert.equal(links.slice(0, -2).map(text).join(""), "Read  café\treport\nnext");
  assert.ok(links.slice(0, -2).every(node => attr(node, "href") === uri));
  assert.deepEqual([text(links.at(-2)!), attr(links.at(-2)!, "href")], ["Other", target]);
  assert.deepEqual([text(links.at(-1)!), attr(links.at(-1)!, "href")], ["Internal", "#bookmark"]);
  assert.equal(text(content.find(node => node.localName === "p")!), "Before Read  café\treport\nnextOther after.InternalMissing");
  const properties = links.map(link => content.find(node => node.localName === "style" && attr(node, "name") === attr(link.children[0]!, "style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "font-weight"), "bold");
  assert.equal(attr(properties[0]!, "color"), "#123456");
  assert.equal(attr(properties[1]!, "font-style"), "italic");
  assert.equal(attr(properties[1]!, "text-underline-type"), "double");
  assert.equal(fetch.mock.callCount(), 0);
});

it("streams long UTF-8 targets and labels through table cells and final runs", async () => {
  const uri = "https://example.test/" + "é".repeat(17000) + '?a=&amp;"', anchor = "目é".repeat(5000) + '&"<>%41', label = "café ".repeat(5000);
  const source = document(`<w:tbl><w:tr><w:tc><w:p><w:hyperlink r:id="link" w:anchor="${escape(anchor)}"><w:r><w:t xml:space="preserve">${label}</w:t></w:r></w:hyperlink></w:p></w:tc></w:tr></w:tbl>`, uri);
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!);
  const links = content.filter(node => node.localName === "a");
  assert.equal(links.length, 1);
  assert.equal(attr(links[0]!, "href"), uri + "#" + anchor);
  assert.equal(text(links[0]!), label);
  assert.ok([...elements(content.find(node => node.localName === "table-cell")!)].includes(links[0]!));
});

for (const mode of ["success", "input limit", "output limit", "storage", "publish", "cancel"] as const) it(`bounds hyperlink ODT I/O and cleans up on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), saved = encode("previous");
  const input = document('<w:p><w:hyperlink r:id="link" w:anchor="" w:tgtFrame="_blank" w:tooltip="Open the reference section"><w:r><w:t>Open target</w:t></w:r></w:hyperlink></w:p>', "https://example.test/reference");
  const source = mode === "storage" || mode === "success" ? createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(input)), "word/padding.bin": new Uint8Array(9 * 1024 * 1024)}) : input;
  await writeFuseFile(fs, "/source.docx", source); await writeFuseFile(fs, "/source.odt", saved);
  const handles = new Set<unknown>();
  let created = 0, closed = 0, chunks = 0;
  const filesystem = new Proxy(fs, {get(target, key) {
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof fs.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); created++; handles.add(entry.fh); return entry;
    };
    if (key === "release") return async (...args: Parameters<typeof fs.release>) => {
      if (handles.delete(args[1])) closed++;
      return target.release(...args);
    };
    if (key === "write" && mode === "storage") return async () => {throw failure;};
    if (key === "publish") return async (parent: Parameters<NonNullable<typeof fs.publish>>[0], name: Uint8Array, source: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof fs.publish>>[3]) => {
      if (mode === "publish") throw failure;
      return target.publish!(parent, name, (async function* () {
        for await (const bytes of source) {
          chunks++; assert.ok(bytes.length <= 16384);
          if (mode === "cancel") controller.abort(failure);
          yield bytes;
        }
      })(), options);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  const operation = runSofficeFileCli(["--convert-to", "odt", "/source.docx"], {filesystem, signal: controller.signal,
    limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 100} : {},
    stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(decode(bytes));}}
  });
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(chunks > 0);
    assert.equal(inspect(await readFuseFile(fs, "/source.odt")).filter(node => node.localName === "a").length, 1);
  } else {
    await assert.rejects(operation, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(fs, "/source.odt"), saved);
  }
  assert.deepEqual(await readFuseFile(fs, "/source.docx"), source);
  if (mode === "storage" || mode === "success") assert.ok(created > 0);
  assert.equal(closed, created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

for (const [name, route] of [["internal", "async"], ["internal-split", "async"], ["internal-two-page", "async"], ["internal", "file"], ["internal", "command"]] as const)
it(`retains the recorded ${name} anchor and destination (${route})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink/${name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const links = content.filter(node => node.localName === "a");
  assert.equal(links.length, 1);
  assert.ok(links.every(link => attr(link, "href") === "#Target_A"));
  assert.equal(links.map(text).join(""), name === "internal-split" ? "Opentarget" : "Open target");
  const destination = content.find(node => node.localName === "p" && node.children.some(child => child.localName === "bookmark-start" && attr(child, "name") === "Target_A"));
  assert.ok(destination);
  assert.equal(text(destination), "DestinationTARGETtail");
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

it("streams escaped internal anchors through styled table runs without treating them as relationship IDs", async () => {
  const anchor = "目é".repeat(5000) + '&"<>', escaped = escape(anchor);
  const source = document(`<w:tbl><w:tr><w:tc><w:p><w:hyperlink w:anchor="${escaped}"><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Open </w:t></w:r><w:r><w:rPr><w:i/></w:rPr><w:t>target</w:t></w:r></w:hyperlink><w:r><w:t xml:space="preserve"> tail</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p><w:bookmarkStart w:id="1" w:name="${escaped}"/><w:r><w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/><w:hyperlink r:id="link"><w:r><w:t>External</w:t></w:r></w:hyperlink><w:hyperlink w:anchor=""><w:r><w:t>Empty</w:t></w:r></w:hyperlink></w:p>`);
  const files = new Map([["/source.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const content = inspect(files.get("/source.odt")!), links = content.filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => [text(link), attr(link, "href")]), [["Open ", "#" + anchor], ["target", "#" + anchor], ["External", target]]);
  const properties = links.slice(0, 2).map(link => content.find(node => node.localName === "style" && attr(node, "name") === attr(link.children[0]!, "style-name"))!.children[0]!);
  assert.equal(attr(properties[0]!, "font-weight"), "bold");
  assert.equal(attr(properties[1]!, "font-style"), "italic");
  assert.equal(attr(content.find(node => node.localName === "bookmark-start")!, "name"), anchor);
  assert.equal(text(content.find(node => node.localName === "table-cell")!), "Open target tail");
});

// Destination/text pairs recorded from @matbee/libreoffice-converter 2.7.2 WASM.
for (const [name, query, anchors] of [
  ["plain", "", ["Chapter_2"]],
  ["unicode", "", ["Section_éΩ"]],
  ["escaped", "", ["Section_A&B"]],
  ["percent", "", ["Section_%41"]],
  ["query", "?download=1&mode=read", ["Chapter_2"]],
  ["reuse", "", ["Chapter_1", "Chapter_2", undefined]],
  ["reuse-reversed", "", ["Chapter_2", "Chapter_1", undefined]],
  ["absent", "", [undefined]],
  ["empty-base", "", [""]],
  ["empty-query", "?download=1&mode=read", [""]],
  ["empty-fragment", "#Old", [""]],
  ["empty-trailinghash", "#", [""]],
  ["absent-fragment", "#Old", [undefined]],
  ["nonempty-fragment", "#Old", ["Chapter_2"]],
  ["empty-reuse", "", ["", "Chapter_2", undefined]],
  ["empty-reuse-reversed", "", [undefined, "Chapter_2", ""]]
] as const) for (const route of (name === "reuse" || name === "empty-reuse") ? ["async", "file", "command"] as const : ["async"] as const)
it(`preserves external relationship anchors and link boundaries: ${name} (${route})`, async () => {
  const uri = "https://example.test/reference" + query, labels = ["Open target", "Second", "Neutral"];
  const input = document("<w:p>" + anchors.map((anchor, index) =>
    `<w:hyperlink r:id="link"${anchor === undefined ? "" : ` w:anchor="${escape(anchor)}"`}><w:r><w:t>${labels[index]}</w:t></w:r></w:hyperlink>`
  ).join("") + "</w:p>", uri);
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  assert.deepEqual(content.filter(node => node.localName === "a").map(link => [text(link), attr(link, "href")]),
    anchors.map((anchor, index) => [labels[index], uri + (anchor === undefined ? "" : "#" + anchor)]));
  assert.deepEqual(content.filter(node => node.localName === "p").map(text), [labels.slice(0, anchors.length).join("")]);
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

// Screen-tip values recorded from @matbee/libreoffice-converter 2.7.2 WASM.
for (const [name, tips] of [
  ["ascii", ["Open the reference section"]],
  ["unicode", ["Résumé 中文 αβ"]],
  ["escaped", ['Quoted "text" & <details>\nnext']],
  ["absent", [undefined]],
  ["forward", ["First tip", "Second tip", undefined]],
  ["reverse", [undefined, "Second tip", "First tip"]],
  ["identical", ["Same tip", "Same tip"]],
  ["long", ["目é".repeat(17000) + '&"<>']]
] as const) for (const route of name === "forward" ? ["async", "file", "command"] as const : ["async"] as const)
it(`retains hyperlink screen tips and their boundaries: ${name} (${route})`, async () => {
  const input = document("<w:p>" + tips.map((tip, index) =>
    `<w:hyperlink r:id="link"${tip === undefined ? "" : ` w:tooltip="${escape(tip)}"`}><w:r><w:t>Label${index}</w:t></w:r></w:hyperlink>`
  ).join("") + "</w:p>");
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const links = content.filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => [text(link), attr(link, "href"), attr(link, "name")]),
    name === "identical" ? [["Label0Label1", target, "Same tip"]] : tips.map((tip, index) => [`Label${index}`, target, tip?.replaceAll("\n", " ")]));
  for (const link of links) if (attr(link, "name") !== undefined)
    assert.equal(link.attributes.find(attribute => attribute.localName === "name")?.namespace, "urn:oasis:names:tc:opendocument:xmlns:office:1.0");
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

// Target-frame values recorded from @matbee/libreoffice-converter 2.7.2 WASM.
for (const [name, frames] of [
  ["blank", ["_blank"]],
  ["self", ["_self"]],
  ["named", ["ReviewPane"]],
  ["absent", [undefined]],
  ["forward", ["_blank", "ReviewPane", undefined]],
  ["reverse", [undefined, "ReviewPane", "_blank"]],
  ["identical", ["ReviewPane", "ReviewPane"]],
  ["escaped", ['Résumé 中文 & "<>']],
  ["long", ["目é".repeat(17000) + '&"<>']]
] as const) for (const route of name === "forward" ? ["async", "file", "command"] as const : ["async"] as const)
it(`retains hyperlink target frames and their boundaries: ${name} (${route})`, async () => {
  const input = document("<w:p>" + frames.map((frame, index) =>
    `<w:hyperlink r:id="link" w:tooltip="Reference details"${name === "identical" ? "" : ' w:anchor="Section"'}${frame === undefined ? "" : ` w:tgtFrame="${escape(frame)}"`}><w:r><w:t>Label${index}</w:t></w:r></w:hyperlink>`
  ).join("") + "</w:p>");
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/source.docx", input]]);
  await writeFuseFile(fs, "/source.docx", input); await writeFuseFile(fs, "/source.odt", encode("previous"));
  const args = ["--headless", "--convert-to", "odt", "/source.docx"];
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}};
  const result = route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr}) : await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr
  });
  assert.equal(result.exitCode, 0);
  const content = inspect(route === "async" ? files.get("/source.odt")! : await readFuseFile(fs, "/source.odt"));
  const links = content.filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => [text(link), attr(link, "href"), attr(link, "target-frame-name")]),
    name === "identical" ? [["Label0Label1", target, "ReviewPane"]] : frames.map((frame, index) => [`Label${index}`, target + "#Section", frame?.replaceAll("\n", " ")]));
  for (const link of links) assert.equal(attr(link, "name"), "Reference details");
  for (const link of links) assert.equal(attr(link, "show"), attr(link, "target-frame-name") === undefined ? undefined : attr(link, "target-frame-name") === "_blank" ? "new" : "replace");
  for (const link of links) if (attr(link, "target-frame-name") !== undefined)
    assert.equal(link.attributes.find(attribute => attribute.localName === "target-frame-name")?.namespace, "urn:oasis:names:tc:opendocument:xmlns:office:1.0");
  assert.deepEqual(route === "async" ? files.get("/source.docx") : await readFuseFile(fs, "/source.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.odt"]);
});

const frameReferences = JSON.parse(readFileSync(new URL("./fixtures/docx-odt-hyperlink-frame/reference.json", import.meta.url), "utf8")) as Record<string, {text: string; href: string; frame: string | null; show: string | null}[]>;
for (const [name, expected] of Object.entries(frameReferences)) it(`matches recorded WASM hyperlink frames: ${name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-hyperlink-frame/${name}.docx`, import.meta.url)));
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--headless", "--convert-to", "odt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const links = inspect(files.get("/source.odt")!).filter(node => node.localName === "a");
  assert.deepEqual(links.map(link => ({text: text(link), href: attr(link, "href"), frame: attr(link, "target-frame-name") ?? null, show: attr(link, "show") ?? null})), expected);
});
