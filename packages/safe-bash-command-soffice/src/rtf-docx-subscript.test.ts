import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {docxMetadata} from "./docx-parts.js";
import cases from "./rtf-docx-subscript-cases.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM exports,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. No live oracle.
const encode = (text: string) => new TextEncoder().encode(text);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes);
  assert.deepEqual([...parts.keys()].sort(), ["word/document.xml", ...Object.keys(docxMetadata)].sort());
  for (const [name, value] of Object.entries(docxMetadata)) assert.deepEqual(parts.get(name), encode(value));
  const body = parseXml(new TextDecoder().decode(parts.get("word/document.xml"))).children.find(n => n.name === "w:body")!;
  return body.children.filter(n => n.name === "w:p").map(p => p.children.filter(n => n.name === "w:r").flatMap(run => {
    const props = run.children.find(n => n.name === "w:rPr")?.children ?? [];
    const script = props.find(n => n.name === "w:vertAlign")?.attributes.find(a => a.name === "w:val")?.value ?? "baseline";
    const properties = props.filter(n => n.name !== "w:vertAlign");
    return run.children.filter(n => n.name === "w:t" || n.name === "w:br").flatMap(n => [...(n.name === "w:br" ? "\n" : n.text)].map(text => ({text, script, properties})));
  }));
}
for (const route of ["file", "sync", "command", "async"] as const) {
  const samples = route === "file" || route === "sync" ? cases : cases.filter(c => c.name === "subscript-mixed-off");
  for (const sample of samples) it(`preserves recorded scoped DOCX ${sample.name} (${route})`, async t => {
    const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
    const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]);
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" || route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.map(p => p.map(c => [c.text, c.script])), sample.paragraphs.map(p => p.flatMap(run => [...run.text].map(c => [c, run.script]))));
    for (const character of actual.flat()) assert.deepEqual(character.properties.map(p => [p.name, p.attributes.map(a => [a.name, a.value])]), [
      ["w:rFonts", [["w:cs", "Noto Sans"]]], ["w:szCs", [["w:val", "24"]]]
    ], "retain Calibri 11pt and Noto Sans 12pt defaults; do not pre-shrink the authored size");
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  });
}

for (const route of ["file", "sync"] as const)
it(`preserves subscript scope, source size, Unicode and stream boundaries (${route})`, async t => {
  const fs = createMemoryFuseFileSystem(); t.after(() => fs.destroy());
  const prefix = "A".repeat(4088), suffix = "界é😀";
  const input = encode(String.raw`{\rtf1\ansi\uc1{\fonttbl{\f0 Calibri;}}\f0\fs22 BEFORE {\sub ` + prefix + String.raw`\u30028?\u233?\u-10179?\u-8704?\line{\nosupersub CLEAR}{\fs28\b BIG}{\plain PLAIN}SUB} AFTER{\fs12 SMALL}{\dn6 DOWN}\par\plain SECOND.\par}`);
  const files = new Map([["/input.rtf", input]]), args = ["--convert-to", "docx", "/input.rtf"];
  await writeFuseFile(fs, "/input.rtf", input);
  const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
  assert.equal(result.exitCode, 0);
  const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
  const runs = [["BEFORE ", "baseline"], [prefix + suffix + "\n", "subscript"], ["CLEAR", "baseline"], ["BIG", "subscript"], ["PLAIN", "baseline"], ["SUB", "subscript"], [" AFTERSMALLDOWN", "baseline"]];
  assert.deepEqual(actual.map(p => p.map(c => [c.text, c.script])), [runs.flatMap(([text, script]) => [...text!].map(c => [c, script])), [..."SECOND."].map(c => [c, "baseline"])]);
  const big = actual[0]!["BEFORE ".length + prefix.length + [...suffix].length + "\nCLEAR".length]!;
  assert.ok(big.properties.some(p => p.name === "w:b"));
  assert.equal(big.properties.find(p => p.name === "w:sz")?.attributes.find(a => a.name === "w:val")?.value, "28");
  assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds subscript DOCX storage and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  t.after(() => backing.destroy());
  const input = encode(cases.find(c => c.name === "subscript-mixed-off")!.rtf), saved = encode("previous DOCX"), scratch = new Set<unknown>();
  let serialized = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384); await this.prepare();
    if (new TextDecoder().decode(bytes).includes('<w:vertAlign w:val="subscript"/>')) {serialized = true; if (mode === "cancel serialization") controller.abort(failure);}
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
  const operation = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
    limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
  if (mode === "success") {
    assert.equal((await operation).exitCode, 0);
    assert.ok(inspect(await readFuseFile(backing, "/input.docx")).flat().some(c => c.script === "subscript"));
  } else {
    await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
  }
  assert.equal(serialized, mode !== "input limit"); assert.equal(scratch.size, 0);
  assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
  assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.docx", "input.rtf"]);
});
