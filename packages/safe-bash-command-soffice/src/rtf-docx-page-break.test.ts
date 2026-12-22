import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseFile, readFuseDirectory, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-docx-page-break-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM DOCX exports, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Paragraph ownership includes the
// repeated break's blank page and the trailing break's empty next-page paragraph.
const encode = (value: string) => new TextEncoder().encode(value);
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function paragraphs(bytes: Uint8Array) {
  const root = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("word/document.xml")));
  return [...elements(root)].filter(n => n.name === "w:p").map(p => ({
    text: [...elements(p)].filter(n => n.name === "w:t").map(n => n.text).join(""),
    pageBreak: [...elements(p)].some(n => n.name === "w:br" && n.attributes.some(a => a.name === "w:type" && a.value === "page"))
  }));
}
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};

for (const sample of cases) for (const route of ["sync", "async", "file", "command"] as const) {
  // Exercise both writers' full matrix and the other adapters' trailing case.
  if ((route === "async" || route === "file") && sample.name !== "trailing") continue;
  it(`retains recorded DOCX page-break paragraphs: ${sample.name} (${route})`, async t => {
    const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "--outdir", "/output", "/input.rtf"];
    const buffered = route === "sync" || route === "async";
    const result = buffered ? await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const output = buffered ? files.get("/output/input.docx")! : await readFuseFile(fs, "/output/input.docx");
    assert.deepEqual(paragraphs(output), sample.paragraphs);
    assert.deepEqual(buffered ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), original);
  });
}

for (const mode of ["success", "input limit", "output limit", "cancel", "publish"])
it(`keeps DOCX page-break conversion bounded and atomic on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const sample = cases.find(c => c.name === "repeat")!, input = encode(sample.rtf), saved = encode("previous output");
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {
      assert.ok(args[3] <= 16384);
      if (mode === "cancel") controller.abort(failure);
      return backing.read(...args);
    },
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {
      assert.ok(args[3].length <= 16384);
      return backing.write!(...args);
    },
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.deepEqual(paragraphs(await readFuseFile(backing, "/input.docx")), sample.paragraphs);
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
});
