import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {rtfTextSteps} from "./rtf-text.js";
import {PdfDocument} from "@poe-code/pdf-ast";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const source = (name: string) => new Uint8Array(readFileSync(new URL(`./fixtures/rtf-footnote-pdf/${name}.rtf`, import.meta.url)));
async function convert(input: Uint8Array, route: "command" | "file" | "bytes" | "sync") {
  const original = input.slice(), args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
  if (route === "bytes" || route === "sync") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    return PdfDocument.load(files.get("/input.pdf")!);
  }
  const fs = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  let stderr = "";
  const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "file" ? await runSofficeFileCli(args, {filesystem, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs: filesystem,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    return PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 2.7.2: the reduced inputs have body "Before 1after."
// and bottom note "1Note body." (baseline 74.6pt). The generated pair has two
// separate numbered notes, with final baseline 74.55pt. Compare note placement
// and binding independently of unrelated font/paragraph metric differences.
for (const route of ["command", "sync"] as const) for (const name of ["starred", "unstarred", "pair"])
it(`renders RTF ${name} footnotes at the page bottom (${route})`, async () => {
  const pdf = await convert(source(name), route);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList(), pair = name === "pair";
  const body = display.glyphs.filter(g => g.baselineY > 400), notes = display.glyphs.filter(g => g.baselineY < 200);
  assert.equal(body.map(g => g.unicode).join(""), pair ? "Before 1after.Second body paragraph.Second reference 2." : "Before 1after.");
  assert.equal(notes.map(g => g.unicode).join(""), pair ? "1Before Base after2Second note." : "1Note body.");
  const anchor = body.find(g => g.unicode === "1")!;
  assert.ok(anchor.baselineY > body[0]!.baselineY, "superscript anchor stays in body flow");
  assert.ok(anchor.fontSize < body[0]!.fontSize);
  assert.ok(Math.abs(notes.at(-1)!.baselineY - (pair ? 74.55 : 74.6)) < 2, "last note sits at the bottom margin");
  assert.ok(display.paths.length > 0, "footnote separator is painted");
});
for (const route of ["file", "bytes"] as const) it(`preserves RTF footnote PDF through ${route}`, async () => {
  const pdf = await convert(source("starred"), route);
  const expected = await convert(source("starred"), "command");
  const actual = pdf.getPage(0).evaluateDisplayList(), wanted = expected.getPage(0).evaluateDisplayList();
  const metrics = (display: typeof actual) => display.glyphs.map(g => [g.unicode, g.fontName, g.fontSize,
    ...g.matrix.slice(0, 5).map(value => Math.round(value * 1000) / 1000), Math.round(g.baselineY * 1000) / 1000]);
  assert.deepEqual(metrics(actual), metrics(wanted));
  assert.deepEqual(actual.paths, wanted.paths);
});
for (const route of ["command", "sync"] as const) it(`keeps each RTF note on its anchor page (${route})`, async () => {
  const note = (text: string) => String.raw`{\super\chftn{\*\footnote\pard\plain\fs24\chftn ${text}}}`;
  const input = encode(String.raw`{\rtf1\ansi\fs24 First ${note("First note.")}after.\par\page Second ${note("Second note.")}after.\par}`);
  const pdf = await convert(input, route);
  assert.equal(pdf.pageCount, 2);
  for (let page = 0; page < 2; page++) {
    const glyphs = pdf.getPage(page).evaluateDisplayList().glyphs;
    const word = page ? "Second" : "First", number = page + 1;
    assert.equal(glyphs.filter(g => g.baselineY > 400).map(g => g.unicode).join(""), `${word} ${number}after.`);
    assert.equal(glyphs.filter(g => g.baselineY < 200).map(g => g.unicode).join(""), `${number}${word} note.`);
  }
});
it("keeps ordinary RTF text unchanged", async () => {
  const pdf = await convert(encode(String.raw`{\rtf1\ansi Before after.\par}`), "command");
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(g => g.unicode).join(""), "Before after.");
  assert.equal(display.paths.length, 0);
});
for (const failure of ["storage", "cancel", "budget", "oversize"] as const)
it(`keeps footnote output atomic and cleans scratch on ${failure}`, async t => {
  const input = failure === "oversize" ? encode(String.raw`{\rtf1 Before {\super\chftn{\*\footnote\chftn ${"Long note words. ".repeat(3000)}}}after.}`) : source("starred");
  const previous = encode("previous PDF"), fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error(`footnote ${failure}`), scratch = new Set<unknown>();
  let reached = false, stderr = "";
  const write = PagedStorage.prototype.write;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384, "bounded retained writes");
    if (decode(bytes).includes('"text":"1Note body."')) {
      reached = true;
      if (failure === "storage") throw reason;
      if (failure === "cancel") controller.abort(reason);
    }
    return write.call(this, position, bytes);
  });
  const filesystem = {...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {const entry = await fs.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof fs.release>) {scratch.delete(args[1]); return fs.release(...args);}
  };
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const pending = createSofficeCommand(failure === "budget" ? {limits: {maxOutputBytes: 1}} : {}).execute({
      command: "soffice", cwd: "/", env: {}, fs: filesystem, ...createCommandArguments(["--convert-to", "pdf", "/input.rtf"]),
      signal: controller.signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += decode(bytes);}}
    });
    if (failure === "cancel") await assert.rejects(async () => await pending, error => error === reason);
    else if (failure === "budget") await assert.rejects(async () => await pending, /limit/i);
    else {assert.equal((await pending).exitCode, 1); assert.ok(stderr.includes(failure === "storage" ? reason.message : "fit"), stderr);}
    if (failure === "storage" || failure === "cancel") assert.equal(reached, true);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.equal(scratch.size, 0);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await fs.destroy();}
});

it("keeps escaped Unicode pairs intact in PDF note text chunks", () => {
  const input = encode(String.raw`{\rtf1 Before {\super\chftn{\*\footnote\chftn \u-10179?\u-8704?}}after.}`);
  const steps = rtfTextSteps(input.length, true), groups: number[] = [];
  let next = steps.next(), note = "";
  while (!next.done) {
    const step = next.value;
    if (step.kind === "read") next = steps.next(input[step.position]);
    else if (step.kind === "group-read") next = steps.next(groups[step.index]);
    else {
      if (step.kind === "group-write") groups[step.index] = step.value;
      if (step.kind === "footnote-text") note += decode(encode(step.value));
      next = steps.next();
    }
  }
  assert.equal(note, "1😀");
});
