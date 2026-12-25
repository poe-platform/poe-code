import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./fixtures/rtf-docx-keep-next.json" with {type: "json"};

// Hashes include explicit complex-script defaults and preserved XML spaces;
// native rereads of all 16 updated controls retain identical pixels and glyphs.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const sha256 = (value: Uint8Array) => createHash("sha256").update(value).digest("hex");
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
async function convert(input: Uint8Array, route: "file" | "sync" | "async" | "command") {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]), original = input.slice();
  const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : "conversion failed");
    assert.deepEqual(input, original);
    const bytes = route === "sync" || route === "async";
    assert.deepEqual(bytes ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    if (!bytes) assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.rtf", "output"]);
    return readZipArchiveEntries(bytes ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx"));
  } finally {await fs.destroy();}
}
function keptParagraphs(parts: Map<string, Uint8Array>) {
  const nodes = [...elements(parseXml(decode(parts.get("word/document.xml"))))];
  assert.equal(nodes.some(node => node.localName === "br" || node.localName === "pageBreakBefore"), false);
  return nodes.filter(node => node.localName === "p" && node.children.some(child => child.localName === "pPr" && child.children.some(property => property.localName === "keepNext")))
    .map(node => [...elements(node)].filter(child => child.localName === "t").map(child => child.text).join(""));
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. The on-case package is the
// property-only diagnostic whose reread matches the reference at 72/144/288 DPI.
// Only the equivalent keepNext w:val="1" spelling is normalized to keepNext.
// Off/reset members are the unchanged recorded packages. No live oracle in CI.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded DOCX keep-with-next ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf);
  assert.equal(sha256(input), sample.inputSHA256);
  const parts = await convert(input, route);
  assert.deepEqual(keptParagraphs(parts), sample.keptParagraphs);
  assert.deepEqual(Object.fromEntries([...parts].map(([name, bytes]) => [name, sha256(bytes)])), sample.members);
});

for (const route of ["async", "command"] as const) for (const setting of ["on", "reset"])
it(`preserves keep-with-next ${setting} through the ${route} API`, async () => {
  const sample = cases.find(sample => sample.name === `keep-next-${setting}-tight`)!;
  assert.deepEqual(keptParagraphs(await convert(encode(sample.rtf), route)), sample.keptParagraphs);
});

for (const route of ["file", "sync"] as const) it(`restores nested keep-with-next and paragraph resets in DOCX (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\keepn Outer\par {\pard Inner\par}Restored\par\pard Reset\par\keepn\plain Last}`);
  assert.deepEqual(keptParagraphs(await convert(input, route)), ["Outer", "Restored", "Last"]);
});

for (const route of ["file", "sync"] as const) it(`exports the enabled numeric-zero keep-next flag to DOCX (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\keepn0 Heading\par\pard Body}`);
  assert.deepEqual(keptParagraphs(await convert(input, route)), ["Heading"]);
});

for (const failure of ["cancel", "output-limit"] as const) it(`keeps DOCX output atomic and releases bounded storage on ${failure}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), cancelled = new Error("cancel kept DOCX");
  const input = encode(cases.find(sample => sample.name === "keep-next-on-tight")!.rtf), previous = encode("previous DOCX");
  const create = fs.createAnonymous!, release = fs.release, write = PagedStorage.prototype.write, scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<typeof create>) {const entry = await create(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof release>) {scratch.delete(args[1]); return release(...args);}
  };
  let serialized = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (decode(bytes).includes("<w:keepNext/>")) {serialized = true; if (failure === "cancel") controller.abort(cancelled);}
    return write.call(this, position, bytes);
  });
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem, signal: controller.signal, limits: failure === "output-limit" ? {maxOutputBytes: 100} : {}, ...sinks
    }), error => failure === "cancel" ? error === cancelled : error instanceof RangeError);
    if (failure === "cancel") assert.ok(serialized);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await fs.destroy();}
});
