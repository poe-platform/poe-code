import {PagedStorage} from "@poe-code/safe-fs/storage";
import {RetainedRtfText} from "./retained-rtf.js";
import {retainTextDocx} from "./retained-docx.js";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {parseXml, type XmlElement} from "@poe-code/safe-fs/xml";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import cases from "./rtf-recording-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0.
// Both revisions and revisions0 enable recording, independently of existing ranges.
const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(decode(bytes));}}};
const attr = (node: XmlElement, name: string) => node.attributes.find(a => a.name === name)?.value;
function* elements(node: XmlElement): Generator<XmlElement> {yield node; for (const child of node.children) yield* elements(child);}
function recording(bytes: Uint8Array, format: string): boolean {
  const parts = readZipArchiveEntries(bytes);
  if (format === "docx") {
    const settings = parts.get("word/settings.xml");
    if (!settings) return false;
    const enabled = [...elements(parseXml(decode(settings)))].some(n => n.name === "w:trackRevisions" && !["0", "false", "off"].includes(attr(n, "w:val") ?? ""));
    if (enabled) {
      assert.ok([...elements(parseXml(decode(parts.get("[Content_Types].xml"))))].some(n => attr(n, "PartName") === "/word/settings.xml" && attr(n, "ContentType")?.endsWith(".settings+xml")));
      assert.ok([...elements(parseXml(decode(parts.get("word/_rels/document.xml.rels"))))].some(n => attr(n, "Type")?.endsWith("/settings") && attr(n, "Target") === "settings.xml"));
    }
    return enabled;
  }
  const changes = [...elements(parseXml(decode(parts.get("content.xml"))))].find(n => n.name === "text:tracked-changes");
  // ODF defaults track-changes to true when the element exists.
  return !!changes && attr(changes, "text:track-changes") !== "false";
}

for (const sample of cases) for (const route of sample.format === "docx" ? ["sync", "file"] as const : ["file"] as const)
it(`preserves recorded recording state: ${sample.name} (${route})`, async () => {
  const input = encode(sample.rtf), original = input.slice(), files = new Map([["/input.rtf", input]]), fs = createMemoryFuseFileSystem();
  try {
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    await writeFuseFile(fs, "/input.rtf", input);
    const args = ["--convert-to", sample.format, "/input.rtf"];
    const result = route === "sync" ? runSofficeCliSync(args, files) : await runSofficeFileCli(args, {filesystem: fs, ...sinks});
    assert.equal(result.exitCode, 0);
    assert.equal(recording(route === "sync" ? files.get(`/input.${sample.format}`)! : await readFuseFile(fs, `/input.${sample.format}`), sample.format), sample.recording);
    assert.deepEqual(input, original); assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
  } finally {await fs.destroy();}
});

for (const route of ["async", "command"] as const) it(`exposes recording through ${route} without leaking into the next input`, async () => {
  const input = encode(cases.find(c => c.name === "docx-record-zero")!.rtf), plain = encode(String.raw`{\rtf1 Plain\par}`);
  const files = new Map([["/input.rtf", input], ["/plain.rtf", plain]]), fs = createMemoryFuseFileSystem();
  try {
    for (const [name, bytes] of files) await writeFuseFile(fs, name, bytes);
    const args = ["--convert-to", "docx", "/input.rtf", "/plain.rtf"];
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0);
    for (const [name, expected] of [["input", true], ["plain", false]] as const) {
      assert.equal(recording(route === "async" ? files.get(`/${name}.docx`)! : await readFuseFile(fs, `/${name}.docx`), "docx"), expected);
    }
  } finally {await fs.destroy();}
});

for (const format of ["docx", "odt", "pdf", "txt"]) it(`changes only recording, preserving adjacent authors, text and styles (${format})`, async () => {
  const source = String.raw`{\rtf1{\*\revtbl{Ada;}{Ben;}}\pard Before\tab {\revised\revauth0\b first}{\deleted\revauthdel1\i second} after.\par}`;
  const outputs: Map<string, Uint8Array>[] = [];
  for (const flag of ["", "\\revisions"]) {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", encode(source.replace("\\pard", flag + "\\pard")));
      assert.equal((await runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
      const bytes = await readFuseFile(fs, `/input.${format}`);
      if (format === "docx" || format === "odt") assert.equal(recording(bytes, format), !!flag);
      outputs.push(format === "docx" || format === "odt" ? readZipArchiveEntries(bytes) : new Map([[format, bytes]]));
    } finally {await fs.destroy();}
  }
  const [off, on] = outputs as [Map<string, Uint8Array>, Map<string, Uint8Array>];
  for (const [name, bytes] of off) {
    if (name === "word/settings.xml") {
      assert.equal(decode(on.get(name)).replace("<w:trackRevisions/>", ""), decode(bytes));
    } else if (format === "odt" && name === "content.xml") {
      assert.equal(decode(on.get(name)).replace('text:track-changes="true"', 'text:track-changes="false"'), decode(bytes));
    } else assert.deepEqual(on.get(name), bytes, name);
  }
  assert.deepEqual([...on.keys()].sort(), [...off.keys()].sort());
});

for (const format of ["docx", "odt"]) for (const mode of ["output limit", "cancel"])
it(`keeps recording output atomic and closes scratch storage: ${format} ${mode}`, async () => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode), scratch = new Set<unknown>();
  const input = encode(cases.find(c => c.name === `${format}-record-plain`)!.rtf), saved = encode("previous output");
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const handle = await backing.createAnonymous!(...args); scratch.add(handle.fh); return handle;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); if (mode === "cancel") controller.abort(failure); return backing.read(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, `/input.${format}`, saved);
    await assert.rejects(runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "output limit" ? {maxOutputBytes: 1} : {}}), error => mode === "output limit" ? error instanceof RangeError : error === failure);
    assert.deepEqual(await readFuseFile(backing, `/input.${format}`), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input); assert.equal(scratch.size, 0);
  } finally {await backing.destroy();}
});

it("retains recording per snapshot across nested groups and a one-page cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const document = new RetainedRtfText(storage, signal), snapshots = [];
    for (const source of [String.raw`{\rtf1{\revisions0}\plain Recorded\par}`, String.raw`{\rtf1{\*\unknown\revisions}Plain\par}`]) {
      const input = encode(source);
      snapshots.push(await document.retain(await storage.append(input), input.length, false, false, true));
    }
    for (const [index, snapshot] of snapshots.entries()) {
      const archive = await retainTextDocx(storage, document, snapshot, signal), output = new Uint8Array(archive.size);
      let offset = 0;
      for await (const bytes of archive.read()) {output.set(bytes, offset); offset += bytes.length;}
      assert.equal(recording(output, "docx"), index === 0);
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const format of ["docx", "odt"]) for (const body of ["", String.raw`\trowd\cellx2400\intbl Cell\cell\row`])
it(`records new changes without existing ranges in ${body ? "table-only" : "empty"} ${format}`, async () => {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.rtf", encode(String.raw`{\rtf1\revisions ${body}}`));
    assert.equal((await runSofficeFileCli(["--convert-to", format, "/input.rtf"], {filesystem: fs, ...sinks})).exitCode, 0);
    assert.equal(recording(await readFuseFile(fs, `/input.${format}`), format), true);
  } finally {await fs.destroy();}
});
