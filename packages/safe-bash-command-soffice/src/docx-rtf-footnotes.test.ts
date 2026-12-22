import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {rtfTextSteps} from "./rtf-text.js";
import footnoteReferences from "./fixtures/docx-rtf-footnotes/reference.json" with {type: "json"};
import endnoteReferences from "./fixtures/docx-rtf-endnotes/reference.json" with {type: "json"};

const encode = (value: string) => new TextEncoder().encode(value);
const decode = (value: Uint8Array | undefined) => new TextDecoder().decode(value);
const fixture = (name: string, kind = "footnote") => new Uint8Array(readFileSync(new URL(name === "pair" || name === "custom" ? `./fixtures/docx-rtf-${kind}s/${name}.docx` : `./fixtures/docx-ruby-notes/ruby-next-${kind}-${name}.docx`, import.meta.url)));
function text(rtf: string) {
  const bytes = encode(rtf.replaceAll("\\chftn ", "@").replaceAll("\\chftn", "@")), parser = rtfTextSteps(bytes.length), groups = new Map<number, number>(), colors = new Map<number, number>();
  let result = "", step = parser.next();
  while (!step.done) {
    const event = step.value;
    let value: number | undefined;
    if (event.kind === "read") value = bytes[event.position];
    else if (event.kind === "group-write") groups.set(event.index, event.value);
    else if (event.kind === "group-read") value = groups.get(event.index);
    else if (event.kind === "color-write") colors.set(event.index, event.value);
    else if (event.kind === "color-read") value = colors.get(event.index);
    else if (event.kind === "text") result += event.value;
    step = parser.next(value);
  }
  return result.trim();
}
function notes(rtf: string) {
  const notes: string[] = [];
  let body = "", at = 0, start = rtf.indexOf("{\\*\\footnote");
  while (start >= 0) {
    body += rtf.slice(at, start);
    let end = start, depth = 0;
    do {
      if (rtf[end] === "\\") end++;
      else if (rtf[end] === "{") depth++;
      else if (rtf[end] === "}") depth--;
      end++;
    } while (depth && end < rtf.length);
    assert.equal(depth, 0);
    notes.push(rtf.slice(start, end));
    at = end; start = rtf.indexOf("{\\*\\footnote", end);
  }
  return {notes, body: body + rtf.slice(at)};
}
function inspect(rtf: string, reference: typeof footnoteReferences[number], kind = "footnote") {
  const output = notes(rtf);
  assert.equal(output.notes.length, reference.notes.length, `each reference has a linked ${kind} destination`);
  for (let index = 0; index < output.notes.length; index++) {
    const actual = output.notes[index]!, expected = reference.notes[index]!;
    assert.equal(actual.includes("\\ftnalt"), kind === "endnote");
    assert.ok(actual.includes("\\sl276\\slmult1"), "note keeps proportional paragraph spacing");
    if (index === 0 && reference.name !== "custom") assert.ok(actual.includes("\\f1\\fs24 Before "), "note text keeps its inherited Arial font after plain resets");
    const visible = (note: string) => text(`{\\rtf1 ${note.replace("{\\*\\footnote", "{")}}`);
    // Writer duplicates the custom star in the note; this checks the retained
    // marker and authored body, without claiming exact glyph rendering parity.
    assert.equal(visible(actual), visible(expected));
    if (!["plain", "pair", "custom"].includes(reference.name)) {
      const instruction = (note: string) => visible(note.replace("{\\*\\fldinst { EQ", "{EQ").replace("{\\*\\fldinst ", "{"));
      assert.equal(instruction(actual), instruction(expected));
    }
  }
  assert.equal(text(output.body), `Before ${reference.name === "custom" ? "*" : "@"}after.\nSecond body paragraph.${reference.name === "pair" ? "\nSecond reference @." : ""}`);
  assert.equal(rtf.split("\\chftn").length - 1, reference.name === "custom" ? 0 : reference.notes.length * 2);
}

// Recorded @matbee/libreoffice-converter 2.7.2 WASM note destinations,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. Reuse the exact source bytes.
for (const [kind, references] of [["footnote", footnoteReferences], ["endnote", endnoteReferences]] as const)
for (const reference of references) it(`retains linked DOCX ${kind}s in RTF (${reference.name})`, async () => {
  const input = fixture(reference.name, kind), original = input.slice(), files = new Map([["/input.docx", input]]);
  assert.equal(createHash("sha256").update(input).digest("hex"), reference.sha256);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  inspect(decode(files.get("/input.rtf")), reference, kind);
  assert.deepEqual(input, original);
});

for (const kind of ["footnote", "endnote"] as const)
it(`retains separate ${kind} paragraphs, note-only fonts, colors and escaped text`, async () => {
  const parts = readZipArchiveEntries(fixture("plain", kind));
  const source = decode(parts.get(`word/${kind}s.xml`));
  const end = `</w:p></w:${kind}></w:${kind}s>`;
  assert.ok(source.endsWith(end));
  parts.set(`word/${kind}s.xml`, encode(source.slice(0, -end.length) + `</w:p><w:p><w:pPr><w:jc w:val="right"/><w:ind w:left="240"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Courier New" w:hAnsi="Courier New"/><w:b/><w:color w:val="008000"/></w:rPr><w:t>Tail é{}\\</w:t></w:r></w:p></w:${kind}></w:${kind}s>`));
  const input = createStoredZipArchive(Object.fromEntries(parts)), files = new Map([["/input.docx", input]]);
  const result = await runSofficeCli(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const rtf = decode(files.get("/input.rtf")), note = notes(rtf).notes[0]!;
  assert.equal(text(rtf.slice(0, rtf.indexOf("\\sectd")) + note.replace("{\\*\\footnote", "{") + "}"), "@Before Base after\nTail é{}\\");
  assert.ok(rtf.includes("Courier;"), rtf);
  assert.ok(rtf.includes("\\red0\\green128\\blue0;"));
  assert.ok(note.includes("\\qr"));
  assert.ok(note.includes("\\li240"));
  assert.ok(note.includes("\\b"));
  assert.deepEqual(files.get("/input.docx"), input);
});

for (const kind of ["footnote", "endnote"] as const)
it(`keeps synchronous DOCX-to-RTF ${kind}s explicitly unsupported and files unchanged`, () => {
  const files = new Map([["/input.docx", fixture("plain", kind)], ["/input.rtf", encode("previous")]]), original = new Map(files);
  const result = runSofficeCliSync(["--convert-to", "rtf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("asynchronous"), result.stderr);
  assert.deepEqual(files, original);
});

for (const kind of ["footnote", "endnote"] as const)
for (const mode of ["file", "command", "storage failure", "cancel storage", "cancel publication", "input limit", "output limit"] as const)
it(`keeps ${kind} RTF output bounded and atomic (${mode})`, async t => {
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = fixture("center", kind), saved = encode("previous RTF"), scratch = new Set<unknown>();
  let reached = false, diagnostic = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    await this.prepare();
    if (decode(bytes).includes("{\\*\\footnote")) {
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
    await writeFuseFile(backing, "/input.docx", input); await writeFuseFile(backing, "/input.rtf", saved);
    const args = ["--convert-to", "rtf", "/input.docx"];
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += decode(bytes);}}};
    const pending = mode === "command" ? createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""), ...io}) : runSofficeFileCli(args, {
      filesystem: fs, signal: controller.signal,
      limits: mode === "input limit" ? {maxInputBytes: 10} : mode === "output limit" ? {maxOutputBytes: 700} : {},
      ...io
    });
    if (mode === "file" || mode === "command") {
      assert.equal((await pending).exitCode, 0, diagnostic);
      inspect(decode(await readFuseFile(backing, "/input.rtf")), (kind === "footnote" ? footnoteReferences : endnoteReferences).find(reference => reference.name === "center")!, kind);
    } else if (mode === "storage failure" || mode === "output limit") {
      assert.equal((await pending).exitCode, 1);
      assert.ok(diagnostic.includes(mode === "output limit" ? "outputBytes limit exceeded" : mode), diagnostic);
    } else await assert.rejects(async () => await pending, error => mode === "input limit" ? error instanceof RangeError : error === failure);
    if (mode !== "input limit") assert.ok(reached);
    if (mode !== "file" && mode !== "command") assert.deepEqual(await readFuseFile(backing, "/input.rtf"), saved);
    assert.deepEqual(await readFuseFile(backing, "/input.docx"), input);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => decode(entry.name)).sort(), ["input.docx", "input.rtf"]);
  } finally {await backing.destroy();}
});
