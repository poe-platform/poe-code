import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";
import { OfficeXml } from "./retained-office-xml.js";

const encode = (text: string) => new TextEncoder().encode(text);
type Route = "sync" | "async" | "file" | "command";
// Recorded LibreOffice WASM 24.8.8.0, @matbee/libreoffice-converter 2.7.2.
// False/off are separate controls: that reference incorrectly enables them.
const cases = JSON.parse(readFileSync(new URL("./fixtures/docx-list-legal/wasm.json", import.meta.url), "utf8")) as {name: string; text: string}[];
const fixture = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/docx-list-legal/${name}.docx`, import.meta.url)));

async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), previous = encode("previous PDF"), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  const fs = createMemoryFuseFileSystem(), args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const output = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    return PdfDocument.load(output).extractText().trim();
  } finally { await fs.destroy(); }
}

function level(index: number, format: string, start: number, template: string, flag = "") {
  return `<w:lvl w:ilvl="${index}"><w:start w:val="${start}"/><w:numFmt w:val="${format}"/>${flag}<w:lvlText w:val="${template}"/><w:suff w:val="space"/></w:lvl>`;
}
function document(flag: string, overrides = "", items = [[1, 0], [1, 1], [1, 2], [1, 2], [1, 0], [1, 1], [1, 2], [2, 2]]) {
  const body = items.map(([id, index]) => `<w:p><w:pPr><w:numPr><w:ilvl w:val="${index}"/><w:numId w:val="${id}"/></w:numPr></w:pPr><w:r><w:t>Item</w:t></w:r></w:p>`).join("");
  return createStoredZipArchive(Object.fromEntries(Object.entries({
    ...docxMetadata,
    "word/document.xml": docxDocumentPrefix + body + docxDocumentSuffix,
    "word/numbering.xml": `<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="1">${level(0, "lowerRoman", 4, "%1.")}${level(1, "upperLetter", 7, "%1.(%2)")}${level(2, "lowerLetter", 2, "[%1/%2/%3]", flag)}</w:abstractNum><w:abstractNum w:abstractNumId="2">${level(0, "lowerRoman", 4, "%1.")}${level(1, "upperLetter", 7, "%1.(%2)")}${level(2, "lowerLetter", 2, "[%1/%2/%3]", flag)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="1"/>${overrides}</w:num><w:num w:numId="2"><w:abstractNumId w:val="2"/></w:num></w:numbering>`
  }).map(([name, value]) => [name, encode(value)])));
}

for (const sample of cases) it(`matches recorded legal numbering: ${sample.name}`, async () => {
  assert.equal(await convert(fixture(sample.name), "command"), sample.text.trim());
});

for (const name of ["list-hierarchy-next-legal-false", "list-legal-control-off"]) it(`preserves ordinary labels for ${name}`, async () => {
  assert.equal(await convert(fixture(name), "command"), cases[0]!.text.trim());
});

for (const route of ["sync", "async", "file", "command"] as const) {
  it(`uses legal current-level formatting with starts, restarts, separators and independent instances (${route})`, async () => {
    const override = '<w:lvlOverride w:ilvl="1"><w:startOverride w:val="9"/></w:lvlOverride>';
    assert.equal(await convert(document('<w:isLgl/>', override), route),
      "iv. Item\niv.(I) Item\n[4/9/2] Item\n[4/9/3] Item\nv. Item\nv.(I) Item\n[5/9/2] Item\n[4/7/2] Item");
  });
  it(`honors an instance-level legal definition (${route})`, async () => {
    assert.equal(await convert(fixture("list-legal-control-override"), route), cases.find(entry => entry.name === "list-legal-control-override")!.text.trim());
  });
  it(`lets an instance-level false flag override the abstract legal definition (${route})`, async () => {
    const override = `<w:lvlOverride w:ilvl="2"><w:startOverride w:val="3"/>${level(2, "lowerLetter", 2, "[%1/%2/%3]", '<w:isLgl w:val="false"/>')}</w:lvlOverride>`;
    assert.equal(await convert(document('<w:isLgl/>', override, [[1, 2], [2, 2]]), route), "[iv/G/c] Item\n[4/7/2] Item");
  });
}

for (const flag of ["", '<w:isLgl w:val="false"/>', '<w:isLgl w:val="0"/>', '<w:isLgl w:val="off"/>'])
it(`keeps ordinary formatting for omitted or disabled legal numbering: ${flag}`, async () => {
  assert.equal(await convert(document(flag, "", [[1, 2]]), "command"), "[iv/G/b] Item");
});
for (const flag of ['<w:isLgl w:val="on"/>', '<w:isLgl w:val="true"></w:isLgl>'])
it(`accepts legal numbering toggle ${flag}`, async () => {
  assert.equal(await convert(document(flag, "", [[1, 2]]), "command"), "[4/7/2] Item");
});
it("does not inherit legal numbering from a replaced abstract level", async () => {
  const override = `<w:lvlOverride w:ilvl="2">${level(2, "lowerLetter", 2, "[%1/%2/%3]")}</w:lvlOverride>`;
  assert.equal(await convert(document('<w:isLgl/>', override, [[1, 2]]), "command"), "[iv/G/b] Item");
});

for (const route of ["file", "command"] as const)
for (const failure of ["none", "storage limit", "cancel numbering", "cancel publication", "output limit"] as const)
it(`legal lists preserve bounded storage and atomic output: ${failure} (${route})`, async t => {
  const input = createStoredZipArchive({...Object.fromEntries(readZipArchiveEntries(document('<w:isLgl/>', "", [[1, 2]]))), "padding.bin": new Uint8Array(9 * 1024 * 1024)});
  const fs = createMemoryFuseFileSystem(), saved = encode("previous PDF"), controller = new AbortController(), stopped = new Error(failure);
  const scratch = new Set<unknown>(); let created = 0, closed = 0, writes = 0, largest = 0, cancelled = false;
  const createAnonymous = fs.createAnonymous!.bind(fs), release = fs.release.bind(fs), read = fs.read.bind(fs), write = fs.write!.bind(fs), publish = fs.publish!.bind(fs);
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", saved);
    fs.createAnonymous = async (...args) => { const entry = await createAnonymous(...args); scratch.add(entry.fh); created++; return entry; };
    fs.release = async (...args) => { if (scratch.delete(args[1])) closed++; return release(...args); };
    fs.read = async (...args) => { assert.ok(args[3] <= 16384, "bounded backing reads"); return read(...args); };
    fs.write = async (...args) => {
      if (scratch.has(args[1])) {
        assert.ok(args[3].length <= 16384, "bounded backing writes");
        if (++writes === 8 && failure === "storage limit") throw stopped;
      }
      return write(...args);
    };
    if (failure === "cancel numbering") {
      const attribute = OfficeXml.prototype.attribute;
      t.mock.method(OfficeXml.prototype, "attribute", async function (this: OfficeXml, ...args: Parameters<typeof attribute>) {
        const result = await attribute.apply(this, args);
        if (await this.name(args[0].name) === "isLgl") { cancelled = true; controller.abort(stopped); }
        return result;
      });
    }
    fs.publish = async (parent, name, chunks, options) => publish(parent, name, (async function* () {
      for await (const bytes of chunks) {
        largest = Math.max(largest, bytes.length);
        if (failure === "cancel publication") controller.abort(stopped);
        yield bytes;
      }
    })(), options);
    const args = ["--convert-to", "pdf", "/input.docx"], limits = failure === "output limit" ? {maxOutputBytes: 10} : {};
    const io = {stdout: {async write() {}}, stderr: {async write() {}}};
    const operation = async () => route === "file" ? runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, limits, ...io})
      : createSofficeCommand({limits}).execute({fs, signal: controller.signal, command: "soffice", cwd: "/", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    if (failure === "none") {
      assert.equal((await operation()).exitCode, 0);
      assert.ok(largest > 0 && largest <= 16384);
    } else await assert.rejects(operation, failure === "output limit" ? {message: "Output byte limit exceeded"} : (error: unknown) => error === stopped);
    if (failure === "cancel numbering") assert.equal(cancelled, true);
    fs.read = read;
    assert.ok(created > 0 && writes > 0); assert.equal(closed, created);
    if (failure !== "none") assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    else assert.equal(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).extractText().trim(), "[4/7/2] Item");
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally { await fs.destroy(); }
});
