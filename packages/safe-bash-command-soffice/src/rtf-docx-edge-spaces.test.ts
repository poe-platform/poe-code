import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-edge-spaces.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live reference tool is used.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write() {}}};
function* elements(node: XmlElement): Generator<XmlElement> {
  yield node;
  for (const child of node.children) yield* elements(child);
}
function paragraphs(output: Uint8Array) {
  const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("word/document.xml"));
  return [...elements(parseXml(xml))].filter(node => node.localName === "p").map(paragraph =>
    [...elements(paragraph)].filter(node => node.localName === "t").map(node => {
      if (node.text.startsWith(" ") || node.text.endsWith(" "))
        assert.equal(node.attributes.find(attribute => attribute.name === "xml:space")?.value, "preserve");
      return node.text;
    }).join(""));
}

// Each distinct writer gets the recorded matrix; wrappers get one smoke case.
for (const route of ["file", "sync"] as const) for (const sample of cases)
it(`preserves recorded RTF DOCX paragraph spaces: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(paragraphs(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), sample.paragraphs);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
    assert.deepEqual(input, original);
  } finally { await fs.destroy(); }
});

for (const route of ["command", "async"] as const) it(`preserves edge spaces through ${route}`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\dntblnsbdb\pard  Alpha Beta  \par}`), original = input.slice();
  const args = ["--convert-to", "docx", "/input.rtf"];
  const files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: new AbortController().signal, stdin: toByteSource(""), ...sinks
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(paragraphs(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), [" Alpha Beta  "]);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  } finally { await fs.destroy(); }
});

for (const route of ["file", "sync"] as const) it(`retains styled, escaped, whitespace-only and paged paragraph edges (${route})`, async () => {
  const text = "A".repeat(4090);
  const input = encode(String.raw`{\rtf1\ansi\dntblnsbdb\pard {\b  }${text}{\i  }\par  \u233?\'20\par  \par Alpha` + "\r\n" + String.raw`Beta\par}`);
  const original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(paragraphs(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")), [" " + text + " ", " é ", " ", "AlphaBeta"]);
    assert.deepEqual(input, original);
  } finally { await fs.destroy(); }
});

for (const mode of ["success", "input limit", "output limit", "cancel", "publish"] as const)
it(`keeps edge-space DOCX IO bounded and output atomic: ${mode}`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(cases.find(sample => sample.name === "spaces-trailing-two")!.rtf), saved = encode("previous DOCX");
  const scratch = new Set<unknown>();
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (mode === "cancel" && new TextDecoder().decode(bytes).includes("<w:t")) controller.abort(failure);
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);},
    async publish(...args: Parameters<NonNullable<typeof fs.publish>>) {if (mode === "publish") throw failure; return fs.publish!(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.docx", saved);
    const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") {
      assert.equal((await operation).exitCode, 0);
      assert.deepEqual(paragraphs(await readFuseFile(fs, "/input.docx")), ["Alpha Beta  "]);
    } else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), saved);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally { await fs.destroy(); }
});
