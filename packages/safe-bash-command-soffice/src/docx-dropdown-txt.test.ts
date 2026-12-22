import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-dropdown-txt/expected.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
// Recorded @matbee/libreoffice-converter 2.7.2, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0, UTF-8 BOM decoded.
// Writer's ASCII exporter omits legacy dropdown fieldmarks even when the
// cached result matches the selected entry; FORMTEXT remains ordinary text.
for (const reference of references) it(`matches recorded DOCX TXT: ${reference.name}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/docx-dropdown-txt/${reference.name}.docx`, import.meta.url)));
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.inputSHA256);
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(decode(files.get("/source.txt")!), reference.text);
  assert.equal(createHash("sha256").update(files.get("/source.docx")!).digest("hex"), reference.inputSHA256);
});

for (const route of ["file", "command"] as const) it(`omits dropdown results through the ${route} route`, async () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-dropdown-txt/dropdown-matching.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  let diagnostic = "";
  try {
    await writeFuseFile(fs, "/source.docx", input);
    const args = ["--headless", "--convert-to", "txt", "--outdir", "/output", "/source.docx"];
    const context = {signal: new AbortController().signal, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const result = route === "file" ? await runSofficeFileCli(args, {...context, filesystem: fs})
      : await createSofficeCommand().execute({...context, command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), stdin: toByteSource("")});
    assert.equal(result.exitCode, 0, diagnostic);
    assert.equal(decode(await readFuseFile(fs, "/output/source.txt")), references[1]!.text);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
  } finally {await fs.destroy();}
});

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
function field(instruction: string, cache: string) {
  return '<w:r><w:fldChar w:fldCharType="begin"/></w:r>'
    + `<w:r><w:instrText xml:space="preserve">${instruction.slice(0, 6)}</w:instrText></w:r><w:r><w:instrText xml:space="preserve">${instruction.slice(6)}</w:instrText></w:r>`
    + '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' + cache + '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
}
async function text(body: string) {
  const input = createStoredZipArchive({"word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`)});
  const files = new Map([["/source.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "txt", "/source.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/source.docx"), input);
  return decode(files.get("/source.txt")!);
}
it("omits split and nested cached results while preserving field and paragraph boundaries", async () => {
  assert.equal(await text('<w:p>' + run(" Before ")
    + field(" formdropdown ".padEnd(256), run("x".repeat(16385)) + '<w:r><w:tab/><w:br/></w:r>' + field("UNKNOWN", run("Nested")))
    + field("FORMDROPDOWN", "") + field("FORMTEXT", run("Alex")) + run(" After ") + '</w:p><w:p>'
    + field("FORMDROPDOWN", run("Sam")) + '</w:p><w:p>' + run("Last") + '</w:p>'), " Before Alex After \n\nLast\n");
});
it("keeps literal text, opaque fields, and dropdown content controls", async () => {
  assert.equal(await text('<w:p>' + run("FORMDROPDOWN ")
    + ["UNKNOWN", "FORMDROPDOWN extra", "FORMDROPDOWN".padEnd(257)].map(instruction => field(instruction, run("Cache "))).join("")
    + '<w:sdt><w:sdtPr><w:dropDownList><w:listItem w:displayText="Alex" w:value="Alex"/></w:dropDownList></w:sdtPr><w:sdtContent>' + run("Alex") + '</w:sdtContent></w:sdt></w:p>'), "FORMDROPDOWN Cache Cache Cache Alex\n");
});

for (const mode of ["cancel", "storage", "budget"] as const) it(`keeps TXT output atomic and releases scratch storage on ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), scratch = new Set<unknown>();
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-dropdown-txt/dropdown-matching.docx", import.meta.url)));
  const reason = new Error("dropdown TXT storage failed"), saved = encode("previous TXT");
  let injected = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode !== "budget" && decode(bytes) === "Before ") {
      injected = true;
      if (mode === "cancel") controller.abort(reason);
      else throw reason;
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/source.docx", input);
    await writeFuseFile(fs, "/source.txt", saved);
    const pending = runSofficeFileCli(["--convert-to", "txt", "/source.docx"], {filesystem, signal: controller.signal,
      limits: mode === "budget" ? {maxOutputBytes: 1} : {}, stdout: {async write() {}}, stderr: {async write(bytes) {diagnostic += decode(bytes);}}});
    if (mode === "cancel") await assert.rejects(pending, error => error === reason);
    else if (mode === "budget") await assert.rejects(pending, /limit/i);
    else {assert.equal((await pending).exitCode, 1); assert.ok(diagnostic.includes(reason.message), diagnostic);}
    if (mode !== "budget") assert.equal(injected, true);
    assert.deepEqual(await readFuseFile(fs, "/source.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/source.txt"), saved);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["source.docx", "source.txt"]);
  } finally {await fs.destroy();}
});
