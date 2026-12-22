import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import references from "./fixtures/docx-txt-notes.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const fixture = (reference: typeof references[number]) => new Uint8Array(readFileSync(new URL(`./fixtures/${reference.fixture}`, import.meta.url)));

// Exact TXT bytes recorded with @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live oracle in CI.
// Paired anchors have internal IDs 7 and 42; displayed labels are sequential.
for (const mode of ["async", "sync"] as const)
for (const reference of references) it(`exports formatted ${reference.kind} TXT labels (${reference.name}, ${mode})`, async () => {
  const input = fixture(reference), original = input.slice(), expected = encode(reference.text);
  assert.equal(hash(input), reference.inputSHA256);
  assert.equal(hash(expected), reference.outputSHA256);
  const files = new Map([["/input.docx", input]]), args = ["--convert-to", "txt", "/input.docx"];
  const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.txt"), expected);
  assert.deepEqual(files.get("/input.docx"), original);
});

const anchor = (kind: string, id: number, custom = "") => `<w:r><w:${kind}Reference w:id="${id}"${custom ? ' w:customMarkFollows="1"' : ""}/>${custom ? `<w:t>${custom}</w:t>` : ""}</w:r>`;
function document(body: string, settings = "") {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`),
    "word/settings.xml": encode(`<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${settings}</w:settings>`)
  });
}
for (const mode of ["async", "sync"] as const) {
  for (const table of [false, true]) it(`numbers mixed notes in document order without counting custom marks (${mode}, table=${table})`, async () => {
    const first = `<w:p>${anchor("footnote", 7)}${anchor("endnote", 42)}${anchor("footnote", 8, "*")}</w:p>`;
    const input = document((table ? `<w:tbl><w:tr><w:tc>${first}</w:tc></w:tr></w:tbl>` : first)
      + `<w:p>${anchor("footnote", 42)}${anchor("endnote", 7)}${anchor("endnote", 42)}</w:p>`);
    const files = new Map([["/input.docx", input]]), args = ["--convert-to", "txt", "/input.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), encode("\ufeff1i*\n2iii\n"));
  });
  for (const section of [false, true]) it(`uses note number formats and starts from ${section ? "section overrides" : "document settings"} (${mode})`, async () => {
    const defaults = '<w:footnotePr><w:numStart w:val="3"/><w:numFmt w:val="upperRoman"/></w:footnotePr><w:endnotePr><w:numStart w:val="26"/><w:numFmt w:val="lowerLetter"/></w:endnotePr>';
    const overrides = '<w:sectPr><w:footnotePr><w:numStart w:val="9"/><w:numFmt w:val="decimalZero"/></w:footnotePr><w:endnotePr><w:numFmt w:val="none"/></w:endnotePr></w:sectPr>';
    const input = document(`<w:p>${anchor("footnote", 42)}${anchor("endnote", 7)}</w:p><w:p>${anchor("footnote", 7)}${anchor("endnote", 42)}</w:p>${section ? overrides : ""}`, defaults);
    const files = new Map([["/input.docx", input]]), args = ["--convert-to", "txt", "/input.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.txt"), encode(section ? "\ufeff09\n10\n" : "\ufeffIIIz\nIVaa\n"));
  });
  it(`bounds expanded automatic note labels (${mode})`, async () => {
    const input = document(`<w:p>${anchor("footnote", 42)}</w:p>`, '<w:footnotePr><w:numStart w:val="2147483647"/><w:numFmt w:val="chicago"/></w:footnotePr>');
    const saved = encode("previous"), files = new Map([["/input.docx", input], ["/input.txt", saved]]), args = ["--convert-to", "txt", "/input.docx"];
    const result = mode === "sync" ? runSofficeCliSync(args, files) : await runSofficeCli(args, files);
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("DOCX note label exceeds supported size"), result.stderr);
    assert.deepEqual(files.get("/input.txt"), saved);
    assert.deepEqual(files.get("/input.docx"), input);
  });
}

for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps note TXT output bounded and atomic (${mode})`, async t => {
  const reference = references.find(reference => reference.kind === "endnote" && reference.name === "pair")!;
  const input = fixture(reference), saved = encode("previous TXT"), backing = createMemoryFuseFileSystem();
  const controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes) === "ii") {
      reached = true;
      if (mode === "storage failure") throw failure;
      if (mode === "cancel storage") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "cancel publication") controller.abort(failure); return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.txt", saved);
    const args = ["--convert-to", "txt", "/input.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io})
      : runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...io,
        limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: encode(reference.text).length - 1} : {}});
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(backing, "/input.txt"), encode(reference.text));
    } else if (mode === "storage failure") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "input limit" || mode === "output limit" ? error instanceof RangeError : error === failure);
    if (mode !== "input limit") assert.ok(reached);
    if (mode !== "file" && mode !== "command") assert.deepEqual(await readFuseFile(backing, "/input.txt"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.txt"]);
  } finally {await backing.destroy();}
});
