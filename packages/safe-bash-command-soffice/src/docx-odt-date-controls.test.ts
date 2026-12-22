import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeFileCli} from "./index.js";
import reference from "./fixtures/docx-odt-date-controls/reference.json" with {type: "json"};

const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const attr = (node: XmlElement, name: string) => node.attributes.find(attribute => attribute.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function text(node: XmlElement): string {
  if (node.name === "text:line-break") return "\n";
  if (node.name === "text:s") return " ".repeat(Number(attr(node, "text:c") ?? 1));
  return node.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" ? part.text : "").join("");
}
function inspect(output: Uint8Array) {
  const nodes = [...elements(parseXml(decode(readZipArchiveEntries(output).get("content.xml")), {retainContent: true}))];
  return {nodes, controls: nodes.filter(node => node.name === "loext:content-control")};
}
async function convert(input: Uint8Array, route: "command" | "file" | "bytes") {
  const args = ["--headless", "--convert-to", "odt", "/input.docx"], original = input.slice();
  const files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  const stdout = {async write() {}}, stderr = {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "bytes" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, stdout, stderr})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout, stderr});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : diagnostic);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    return inspect(route === "bytes" ? files.get("/input.odt")! : await readFuseFile(fs, "/input.odt"));
  } finally {await fs.destroy();}
}

// Recorded ODT controls survive independent Writer DOCX/PDF rereads. Compare
// that editable XML contract without a live oracle or a pixel-parity claim.
for (const sample of reference.cases) it(`retains recorded editable date controls (${sample.name})`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-odt-date-controls/${sample.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
  const {nodes, controls} = await convert(input, "command");
  assert.deepEqual(controls.map(node => ({attributes: Object.fromEntries(node.attributes.map(a => [a.localName, a.value])), text: text(node)})), sample.controls);
  assert.equal(nodes.filter(node => node.name === "text:text-input").length, 0);
  assert.equal(text(nodes.find(node => node.name === "office:text")!), `Before ${sample.name === "plain" ? "Alex" : sample.controls.map(control => control.text).join("")} AfterUnchanged ordinary text.`);
});
for (const route of ["file", "bytes"] as const) it(`retains typed date metadata through ${route}`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-date-controls/date-display.docx", import.meta.url)));
  const {controls} = await convert(input, route);
  assert.deepEqual(controls.map(node => ({attributes: Object.fromEntries(node.attributes.map(a => [a.localName, a.value])), text: text(node)})), reference.cases[1]!.controls);
});

it("streams authored date metadata without locale conversion or text reformatting", async t => {
  const format = 'd'.repeat(16380) + 'é &quot;月&quot; &amp; &lt; &#10;&#9;&#13;';
  const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:sdt><w:sdtPr><w:date w:fullDate="2026-12-18T01:02:03+05:30"><w:dateFormat w:val="${format}"/><w:lid w:val="ja-JP"/></w:date></w:sdtPr><w:sdtContent><w:r><w:t>Authored display</w:t></w:r></w:sdtContent></w:sdt><w:r><w:t xml:space="preserve"> ordinary</w:t></w:r></w:p></w:body></w:document>`)});
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, `unbounded write: ${bytes.length}`);
    return write.call(this, position, bytes);
  });
  const {controls, nodes} = await convert(input, "command");
  assert.equal(controls.length, 1);
  assert.equal(attr(controls[0]!, "loext:date"), "true");
  assert.equal(attr(controls[0]!, "loext:current-date"), "2026-12-18T01:02:03+05:30");
  assert.equal(attr(controls[0]!, "loext:date-format"), 'd'.repeat(16380) + 'é "月" & < \n\t\r');
  assert.equal(attr(controls[0]!, "loext:date-rfc-language-tag"), "ja-JP");
  assert.equal(text(controls[0]!), "Authored display");
  assert.equal(text(nodes.find(node => node.name === "office:text")!), "Authored display ordinary");
});

for (const failure of ["storage failure", "cancel storage", "cancel publication"] as const)
it(`preserves date source, destination and scratch cleanup on ${failure}`, async t => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-odt-date-controls/date.docx", import.meta.url)));
  const previous = new TextEncoder().encode("previous ODT"), fs = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(failure), scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  let reached = false, diagnostic = "";
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("loext:date=")) {
      reached = true;
      if (failure === "storage failure") throw reason;
      if (failure === "cancel storage") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const backing = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (failure === "cancel publication") controller.abort(reason); return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.odt", previous);
    const pending = createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: backing,
      ...createCommandArguments(["--convert-to", "odt", "/input.docx"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}});
    if (failure === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(failure), diagnostic);
    } else await assert.rejects(async () => await pending, error => error === reason);
    assert.ok(reached);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), previous);
    assert.equal((await readFuseDirectory(fs, "/")).length, 2);
  } finally {await fs.destroy();}
});
