import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./rtf-docx-before-cases.json" with {type: "json"};

// Recorded LibreOffice WASM exports; provenance and artifact hashes accompany the cases.
const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array) => new TextDecoder().decode(value);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function inspect(bytes: Uint8Array) {
  const parts = readZipArchiveEntries(bytes), root = parseXml(decode(parts.get("word/document.xml")!), {retainContent: true});
  const paragraphs = [...elements(root)].filter(node => node.name === "w:p");
  return {parts, root, before: paragraphs.map(node => Number(node.children.find(node => node.name === "w:pPr")?.children.find(node => node.name === "w:spacing")?.attributes.find(attribute => attribute.name === "w:before")?.value ?? 0)),
    text: paragraphs.map(node => [...elements(node)].filter(node => node.name === "w:t").map(node => node.text).join(""))};
}
function canonical(node: XmlElement): string {
  const attributes = node.name === "w:spacing" ? node.attributes.filter(attribute => attribute.name !== "w:before") : node.attributes;
  if (node.name === "w:spacing" && !attributes.length) return "";
  const content = node.content.map(child => child.kind === "element" ? canonical(child) : child.kind === "text" ? child.text : "").join("");
  if (node.name === "w:pPr" && !content) return "";
  return `<${node.name}${attributes.map(attribute => ` ${attribute.name}=${JSON.stringify(attribute.value)}`).sort().join("")}>${content}</${node.name}>`;
}
function unchanged(actual: ReturnType<typeof inspect>) {
  assert.deepEqual([...actual.parts.keys()].sort(), Object.keys(recorded.baseline).sort());
  for (const [name, value] of Object.entries(recorded.baseline)) {
    if (name === "word/document.xml") assert.equal(canonical(actual.root), canonical(parseXml(value, {retainContent: true})), "only spacing before paragraphs changes");
    else assert.equal(decode(actual.parts.get(name)!), value, name);
  }
}

// After-spacing controls are covered by rtf-docx-after.test.ts.
for (const route of ["sync", "file"] as const) for (const sample of recorded.cases.filter(sample => sample.name !== "after-24"))
it(`preserves recorded DOCX paragraph space before: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.before, sample.before);
    assert.deepEqual(actual.text, ["FIRST.", "MIDDLE.", "LAST."]);
    unchanged(actual);
    // There is no inherited paragraph spacing in this minimal DOCX package.
    // Omitting a zero therefore resets it and keeps plain/zero controls byte-identical.
    if (sample.before.every(value => value === 0)) assert.equal(decode(actual.parts.get("word/document.xml")!), recorded.baseline["word/document.xml"]);
    assert.deepEqual(route === "sync" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const route of ["sync", "file"] as const) for (const [name, body, before] of [
  ["single twips and explicit zero", String.raw`\sb1 A\par\sb241 B\par\sb0 C\par\sb480 D\par\pard E`, [1, 241, 0, 480, 0]],
  ["plain preserves paragraph spacing", String.raw`\sb240 A\plain B\par C\par\pard D`, [240, 240, 0]],
  ["group restores spacing", String.raw`\sb240 A{\sb480 B\par}C\par\pard D`, [480, 240, 0]],
  ["paragraph end wins", String.raw`\sb240 A\sb480 B\sb241\par\pard C`, [241, 0]]
] as const)
it(`preserves spacing state: ${name} (${route})`, async () => {
  const input = encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Calibri;}}\fs22 ${body}}`), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", "docx", "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.deepEqual(inspect(route === "sync" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx")).before, before);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const)
it(`exposes paragraph space before through ${route}`, async () => {
  const sample = recorded.cases.find(sample => sample.name === "before-reset")!, input = encode(sample.rtf), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--headless", "--convert-to", "docx", "/input.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal, ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    const actual = inspect(route === "async" ? files.get("/input.docx")! : await readFuseFile(fs, "/input.docx"));
    assert.deepEqual(actual.before, sample.before);
    unchanged(actual);
    assert.deepEqual(route === "async" ? files.get("/input.rtf") : await readFuseFile(fs, "/input.rtf"), input);
  } finally {await fs.destroy();}
});

for (const mode of ["success", "input limit", "output limit", "cancel serialization", "publish"] as const)
it(`bounds spaced DOCX IO and preserves atomic output on ${mode}`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = encode(recorded.cases.find(sample => sample.name === "before-24")!.rtf), saved = encode("previous DOCX");
  const scratch = new Set<unknown>(); let opened = 0, serializedProperty = false;
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes('<w:spacing w:before="480"/>')) {
      serializedProperty = true;
      if (mode === "cancel serialization") controller.abort(failure);
    }
    return write.call(this, position, bytes);
  });
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(...args: Parameters<NonNullable<typeof backing.publish>>) {if (mode === "publish") throw failure; return backing.publish!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.docx", saved);
    const execution = runSofficeFileCli(["--convert-to", "docx", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}
    });
    if (mode === "success") {
      assert.equal((await execution).exitCode, 0);
      assert.deepEqual(inspect(await readFuseFile(backing, "/input.docx")).before, [0, 480, 0]);
    } else {
      await assert.rejects(execution, error => mode.endsWith("limit") ? error instanceof RangeError : error === failure);
      assert.deepEqual(await readFuseFile(backing, "/input.docx"), saved);
    }
    assert.equal(serializedProperty, mode !== "input limit");
    if (mode !== "input limit") assert.ok(opened > 0);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
