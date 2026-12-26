import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import { FsError } from "safe-bash-contracts/errors";
import { bindFileOutputBudget } from "safe-bash-contracts/filesystem-output";
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { PdfDocument, PdfRetainedDocument, cosDict, cosName, cosString, cosArray, cosNumber, cosStream, dictSet, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftotextCommand, runPdftotextCli } from "./index.js";

function pdf(encrypted = false) {
  const doc = PdfDocument.create();
  const first = doc.addPage(); first.drawText("café — first", { x: 20, y: 100, size: 12 });
  first.drawText("hyphen-", { x: 20, y: 80, size: 12 }); first.drawText("ation", { x: 20, y: 65, size: 12 });
  doc.addPage().drawText("second page", { x: 20, y: 100, size: 12 }); doc.addPage();
  return doc.save(encrypted ? { encrypt: { userPassword: "reader", ownerPassword: "owner" } } : {});
}
function encoded(text: string, encoding: string) {
  if (encoding === "Latin1" || encoding === "Symbol" || encoding === "ZapfDingbats") return Uint8Array.from(text, character => character.charCodeAt(0));
  if (encoding === "UTF-16") {
    const bytes = new Uint8Array(text.length * 2), view = new DataView(bytes.buffer);
    for (let i = 0; i < text.length; i++) view.setUint16(i * 2, text.charCodeAt(i)); return bytes;
  }
  return new TextEncoder().encode(text);
}
async function fixture(input: Uint8Array, args: readonly string[], stdin = false) {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.pdf", input); await writeFuseFile(fs, "/output.txt", new TextEncoder().encode("old output"));
  let wholeReads = 0, payloadWrites = 0, published = 0; const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const guarded = new Proxy(fs, { get(_target, key) {
    if (key === "readFile") return async () => { wholeReads++; throw new Error("whole reads forbidden"); };
    if (key === "writeFile") return async () => { payloadWrites++; throw new Error("whole writes forbidden"); };
    if (key === "publish") return async (...values: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { const result = await fs.publish!(...values); published++; return result; };
    const value = Reflect.get(fs, key); return typeof value === "function" ? value.bind(fs) : value;
  } });
  const carrier = createCommandArguments(args); const controller = new AbortController();
  const context = { command: "pdftotext", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    stdin: (async function* (): AsyncGenerator<Uint8Array, void, unknown> { if (!stdin) return; const buffer = new Uint8Array(37); for (let at = 0; at < input.length; at += buffer.length) { const size = Math.min(buffer.length, input.length - at); buffer.set(input.subarray(at, at + size)); yield buffer.subarray(0, size); } })(),
    signal: controller.signal, stdout: { async write(bytes: Uint8Array) { await Promise.resolve(); stdout.push(bytes); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  return { fs, context, controller, stdout, stderr, counts: () => ({ wholeReads, payloadWrites, published }), async clean() { assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); } };
}
const joined = (chunks: Uint8Array[]) => new Uint8Array(Buffer.concat(chunks));
for (const [eol, separator] of [["unix", "\n"], ["dos", "\r\n"], ["mac", "\r"]] as const) {
  for (const noPageBreak of [false, true]) {
    test(`raw columns have no paragraph breaks (${eol}, nopgbrk=${noPageBreak})`, async () => {
      const input = await readFile(new URL("../../pdf-ast/src/fixtures/raw-text-columns.pdf", import.meta.url));
      const args = ["-raw", "-f", "1", "-l", "1", "-eol", eol, ...(noPageBreak ? ["-nopgbrk"] : []), "input.pdf", "-"];
      const expected = ["Left one", "Left two", "Left three", "Right one", "Right two", "Right three"].join(separator)
        + (noPageBreak ? "" : "\f");
      const f = await fixture(input, args);
      assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
      assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
      assert.equal((await runPdftotextCli(args, new Map([["input.pdf", input]]))).output, expected);
      await f.clean();
    });
  }
}
// Poppler 24.02 records ALPHA\nBRAVO\n for two pages with -raw -nopgbrk.
// Keep this command's existing absence of a final newline and empty-page text.
for (const [eol, separator] of [["unix", "\n"], ["dos", "\r\n"], ["mac", "\r"]] as const) {
  for (const { name, pages, flags, expected } of [
    { name: "adjacent pages", pages: ["ALPHA", "BRAVO"], flags: ["-nopgbrk"], expected: `ALPHA${separator}BRAVO` },
    { name: "empty pages", pages: ["", "ALPHA", "", "BRAVO", ""], flags: ["-nopgbrk"], expected: `ALPHA${separator}BRAVO` },
    { name: "selected pages", pages: ["OMIT", "ALPHA", "", "BRAVO", "OMIT"], flags: ["-nopgbrk", "-f", "2", "-l", "4"], expected: `ALPHA${separator}BRAVO` },
    { name: "single selected page", pages: ["ALPHA", "BRAVO"], flags: ["-nopgbrk", "-f", "2", "-l", "2"], expected: "BRAVO" },
    { name: "only empty pages", pages: ["", ""], flags: ["-nopgbrk"], expected: "" },
    { name: "formfeeds", pages: ["ALPHA", "", "BRAVO"], flags: [], expected: "ALPHA\f\fBRAVO\f" },
    { name: "within-page order", pages: ["ZULU\nALPHA", "BRAVO"], flags: ["-nopgbrk"], expected: `ZULU${separator}ALPHA${separator}BRAVO` },
  ]) {
    test(`raw page boundaries: ${name}, ${eol}`, async t => {
      const doc = PdfDocument.create();
      for (const text of pages) {
        const page = doc.addPage();
        for (const [line, word] of text.split("\n").entries()) {
          if (word) page.drawText(word, { x: 20, y: 100 - line * 20, size: 12 });
        }
      }
      const input = doc.save(), args = ["-raw", "-eol", eol, ...flags, "input.pdf", "-"];
      await t.test("buffered", async () => {
        const result = await runPdftotextCli(args, new Map([["input.pdf", input]]));
        assert.equal(result.exitCode, 0);
        assert.equal(result.output, expected);
      });
      await t.test("retained", async () => {
        const f = await fixture(input, args);
        try {
          assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
          assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
          assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 0 });
        } finally { await f.clean(); await f.fs.destroy(); }
      });
    });
  }
}
for (const encoding of ["Latin1", "UTF-16"]) {
  test(`raw page separator uses ${encoding} output encoding`, async () => {
    const doc = PdfDocument.create();
    for (const text of ["café", "BRAVO"]) doc.addPage().drawText(text, { x: 20, y: 100, size: 12 });
    const input = doc.save(), args = ["-raw", "-nopgbrk", "-enc", encoding, "-eol", "dos", "input.pdf", "output.txt"];
    const expected = "café\r\nBRAVO", f = await fixture(input, args);
    try {
      assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
      assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), encoded(expected, encoding));
      assert.equal((await runPdftotextCli(args, new Map([["input.pdf", input]]))).output, expected);
    } finally { await f.clean(); await f.fs.destroy(); }
  });
}
for (const maximum of [10, 11]) {
  test(`raw page separator counts towards the ${maximum}-byte output limit`, async () => {
    const doc = PdfDocument.create();
    for (const text of ["ALPHA", "BRAVO"]) doc.addPage().drawText(text, { x: 20, y: 100, size: 12 });
    const input = doc.save(), f = await fixture(input, ["-raw", "-nopgbrk", "input.pdf", "output.txt"]);
    const cleanups: (() => void | Promise<void>)[] = [];
    const context = { ...f.context, registerCleanup(cleanup: () => void | Promise<void>) { cleanups.push(cleanup); } };
    const refused = new Error("output byte limit");
    let used = 0;
    bindFileOutputBudget(context, sink => ({ async write(bytes) {
      if (used + bytes.length > maximum) throw refused;
      used += bytes.length;
      await sink.write(bytes);
    } }));
    try {
      if (maximum === 10) await assert.rejects(async () => createPdftotextCommand().execute(context), error => error === refused);
      else assert.equal((await createPdftotextCommand().execute(context)).exitCode, 0);
      assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), maximum === 10 ? "old output" : "ALPHA\nBRAVO");
      assert.deepEqual(await readFuseFile(f.fs, "/input.pdf"), input);
      assert.equal(f.counts().published, maximum === 10 ? 0 : 1);
    } finally {
      for (const cleanup of cleanups) await cleanup();
      await f.clean(); await f.fs.destroy();
    }
  });
}
for (const encoding of ["UTF-8", "Latin1", "ASCII7", "UTF-16", "Symbol", "ZapfDingbats"]) {
  test(`retained raw file input preserves ${encoding} bytes and atomic file output`, async () => {
    const input = pdf(); const args = ["-raw", "-enc", encoding, "-eol", "dos", "input.pdf", "output.txt"];
    const expected = await runPdftotextCli(args, new Map([["input.pdf", input]])); const f = await fixture(input, args);
    const result = await createPdftotextCommand().execute(f.context);
    assert.equal(result.exitCode, expected.exitCode); assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), encoded(expected.output, encoding));
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 1 }); await f.clean();
  });
}
test("retained raw stdin accepts reused chunks, page selection and a slow stdout sink", async () => {
  const input = pdf(true); const args = ["-raw", "-upw", "reader", "-f", "2", "-l", "2", "-nopgbrk", "-", "-"];
  const expected = await runPdftotextCli(args, new Map(), input); const f = await fixture(input, args, true);
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.deepEqual(joined(f.stdout), new TextEncoder().encode(expected.output)); assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 0 }); await f.clean();
});
test("retained raw input limit rejects before any output publication", async () => {
  const input = pdf(); const f = await fixture(input, ["-raw", "input.pdf", "output.txt"]);
  await assert.rejects(async () => createPdftotextCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(f.context));
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), "old output"); assert.equal(f.counts().published, 0); await f.clean();
});

for (const flags of [["-f", "9"], ["-l", "-1"], ["-eol", "invalid"], ["-q", "-eol", "invalid"], ["-eol", "mac", "-nopgbrk"]]) {
  test(`retained raw preserves range and EOL diagnostics: ${flags.join(" ")}`, async () => {
    const input = pdf(); const args = ["-raw", ...flags, "input.pdf", "-"]; const expected = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    const f = await fixture(input, args); assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(joined(f.stderr)), expected.stderr); assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.output); await f.clean();
  });
}
for (const quiet of [false, true]) {
  test(`retained raw preserves password errors and existing output (quiet=${quiet})`, async () => {
    const input = pdf(true); const args = ["-raw", ...(quiet ? ["-q"] : []), "-upw", "wrong", "input.pdf", "output.txt"];
    const expected = await runPdftotextCli(args, new Map([["input.pdf", input]])); const f = await fixture(input, args);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.equal(new TextDecoder().decode(joined(f.stderr)), expected.stderr);
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), "old output"); assert.equal(f.counts().published, 0); await f.clean();
  });
}
test("retained raw preserves the destination after a partially accepted staging write fails", async () => {
  const f = await fixture(pdf(), ["-raw", "input.pdf", "output.txt"]); const base = f.context.fs;
  f.context.fs = new Proxy(Object.create(base) as typeof base, { get(_target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => {
      const source = args[2];
      args[2] = (async function* () { for await (const bytes of source) { yield bytes; throw new FsError("EIO", { path: "/output.txt" }); } })();
      return base.publish!(...args);
    };
    const value = Reflect.get(base, key); return typeof value === "function" ? value.bind(base) : value;
  } });
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 2);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), "old output"); assert.equal(f.counts().published, 0);
  assert.deepEqual((await readFuseDirectory(f.fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "output.txt", "scratch"]); await f.clean();
});
test("retained raw propagates sink errors and removes all staged results", async () => {
  const f = await fixture(pdf(), ["-raw", "input.pdf", "-"]); const failure = { reason: "slow sink closed" };
  f.context.stdout.write = async () => { throw failure; };
  await assert.rejects(async () => createPdftotextCommand().execute(f.context), error => error === failure); await f.clean();
});
test("retained raw cancels stdin and cleans its partial staging", async () => {
  const input = pdf(); const f = await fixture(input, ["-raw", "-", "-"], true); const reason = { reason: "cancel input" }; let closed = false;
  f.context.stdin = (async function* () { try { yield input.subarray(0, 30); f.controller.abort(reason); yield input.subarray(30); } finally { closed = true; } })();
  await assert.rejects(async () => createPdftotextCommand().execute(f.context), error => error === reason);
  assert.equal(closed, true); assert.equal(f.stdout.length, 0); await f.clean();
});
test("retained raw supports publishing over its retained input after extraction", async () => {
  const input = pdf(); const args = ["-raw", "input.pdf", "input.pdf"]; const expected = await runPdftotextCli(args, new Map([["input.pdf", input]]));
  const f = await fixture(input, args); assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/input.pdf")), expected.output); await f.clean();
});
for (const encoding of ["UTF-8", "Latin1", "ASCII7", "UTF-16", "Symbol", "ZapfDingbats"]) {
  test(`retained raw HTML metadata preserves ${encoding}, escaping and body-only EOL conversion`, async () => {
    const doc = PdfDocument.create();
    doc.setMetadata({ title: "café <title> & 'quote'", author: 'A "writer"', subject: "topic", creator: "tool", producer: "engine" });
    doc.addPage().drawText("café <text> & 'quote'", { x: 20, y: 100, size: 12 }); doc.addPage();
    const input = doc.save(), args = ["-raw", "-htmlmeta", "-enc", encoding, "-eol", "dos", "input.pdf", "output.txt"];
    const expected = await runPdftotextCli(args, new Map([["input.pdf", input]])); const f = await fixture(input, args);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), encoded(expected.output, encoding));
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 1 }); await f.clean();
  });
}
test("retained HTML streams large escaped metadata across a surrogate boundary without whole reads", async () => {
  const doc = PdfDocument.create(); doc.setMetadata({ title: "&".repeat(4095) + "😀" + "<".repeat(8192) });
  doc.addPage().drawText("kept", { x: 20, y: 100, size: 12 });
  const input = doc.save(), args = ["-raw", "-htmlmeta", "input.pdf", "-"];
  const expected = await runPdftotextCli(args, new Map([["input.pdf", input]])); const f = await fixture(input, args);
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.output); assert.equal(f.counts().wholeReads, 0); await f.clean();
});
for (const failure of [{ reason: "backend unavailable" }, new Error("backend password service unavailable"), new FsError("EIO", { path: "/input.pdf" })]) {
  test(`retained raw preserves backend read failures and cleanup: ${String(failure)}`, async () => {
    const f = await fixture(pdf(), ["-raw", "input.pdf", "output.txt"]); const base = f.context.fs; let closed = false;
    f.context.fs = new Proxy(Object.create(base) as typeof base, { get(_target, key) {
      if (key === "read") return async () => { throw failure; };
      if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => { closed = true; await base.release(...args); throw new Error("secondary close failure"); };
      const value = Reflect.get(base, key); return typeof value === "function" ? value.bind(base) : value;
    } });
    await assert.rejects(async () => createPdftotextCommand().execute(f.context), error => error === failure);
    assert.equal(closed, true); assert.equal(f.stderr.length, 0); assert.equal(f.counts().published, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), "old output"); await f.clean();
  });
}
for (const stdin of [false, true]) for (const html of [false, true]) {
  test(`retained raw budgets only the PDF at the exact configured input limit (stdin=${stdin}, html=${html})`, async () => {
    const input = pdf(), args = ["-raw", ...(html ? ["-htmlmeta"] : []), stdin ? "-" : "input.pdf", "output.txt"];
    const f = await fixture(input, args, stdin), totals: number[] = [];
    const result = await createPdftotextCommand({ limits: { maxInputBytes: input.length } }).execute({ ...f.context,
      inputBudget: { maxBytes: input.length, check(total) { assert.ok(total <= input.length); totals.push(total); } } });
    assert.equal(result.exitCode, 0); assert.equal(Math.max(...totals), input.length);
    assert.equal(f.counts().published, 1); await f.clean();
  });
}

for (const encoding of ["UTF-8", "UTF-16", "Latin1"]) for (const stdin of [false, true]) {
  test(`retained raw URLs preserve duplicates, existing text and page isolation (${encoding}, stdin=${stdin})`, async () => {
    const doc = PdfDocument.create();
    for (const text of ["https://example.test/already", "", "other page"]) {
      const page = doc.addPage(); if (text) page.drawText(text, { x: 10, y: 30, size: 10 });
      const links = ["https://example.test/already", "https://example.test/new", "https://example.test/new", "https://example.test/café"];
      dictSet(page.dict, "Annots", cosArray(links.map(uri => doc.cos.allocateObject(cosDict({
        Type: cosName("Annot"), Subtype: cosName("Link"), Rect: cosArray([0, 0, 30, 30].map(value => cosNumber(value))),
        A: cosDict({ S: cosName("URI"), URI: cosString(uri) }),
      })))));
    }
    const input = doc.save(), args = ["-raw", "-urls", "-enc", encoding, "-eol", "dos", stdin ? "-" : "input.pdf", stdin ? "-" : "output.txt"];
    const expected = await runPdftotextCli(args, new Map([["input.pdf", input]]), stdin ? input : undefined);
    const f = await fixture(input, args, stdin);
    assert.equal((await createPdftotextCommand({ limits: { maxInputBytes: input.length } }).execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(stdin ? joined(f.stdout) : await readFuseFile(f.fs, "/output.txt"), encoded(expected.output, encoding));
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: stdin ? 0 : 1 }); await f.clean();
  });
}

for (const flags of [["-x", "40", "-W", "30"], ["-y", "690", "-H", "35"], ["-r", "144", "-x", "80", "-W", "60"], ["-cropbox"], ["-cropbox", "-x", "5", "-W", "30", "-htmlmeta"], ["-W", "0", "-H", "-1", "-urls"]]) {
  test(`retained raw crop preserves grouped words and bytes: ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.load(pdf());
    const first = doc.getPage(0); dictSet(doc.cos.resolveDict(dictGet(first.dict, "Parent"))!, "CropBox", cosArray([30, 60, 150, 115].map(value => cosNumber(value))));
    const input = doc.save(), args = ["-raw", ...flags, "input.pdf", "output.txt"], expected = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    const f = await fixture(input, args); assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), new TextEncoder().encode(expected.output));
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 1 }); await f.clean();
  });
}

for (const encoding of ["UTF-8", "UTF-16", "Latin1"]) for (const flags of [[], ["-htmlmeta", "-eol", "dos"], ["-cropbox", "-r", "144", "-eol", "mac"]]) {
  test(`retained raw TSV preserves page rows and encoding: ${encoding} ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.load(pdf()); doc.setTitle("TSV <pages>");
    dictSet(doc.getPage(0).dict, "CropBox", cosArray([30, 60, 150, 115].map(value => cosNumber(value))));
    const input = doc.save(), args = ["-raw", "-tsv", "-enc", encoding, ...flags, "-", "output.txt"], expected = await runPdftotextCli(args, new Map(), input);
    const f = await fixture(input, args, true); assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), encoded(expected.output, encoding));
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 1 }); await f.clean();
  });
}

for (const mode of ["-bbox", "-bbox-layout"]) for (const flags of [[], ["-r", "144", "-cropbox", "-x", "5", "-W", "30"], ["-htmlmeta", "-eol", "dos", "-tsv"], ["-q", "-enc", "UTF-16"]]) {
  test(`retained raw bounding boxes preserve markup and diagnostics: ${mode} ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.load(pdf()); doc.setTitle("Bounds <page>");
    dictSet(doc.getPage(0).dict, "CropBox", cosArray([30, 60, 150, 115].map(value => cosNumber(value))));
    const input = doc.save(), args = ["-raw", mode, ...flags, "input.pdf", "output.txt"], expected = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    const f = await fixture(input, args); assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(await readFuseFile(f.fs, "/output.txt"), encoded(expected.output, flags.includes("UTF-16") ? "UTF-16" : "UTF-8"));
    assert.equal(new TextDecoder().decode(joined(f.stderr)), expected.stderr);
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 1 }); await f.clean();
  });
}

for(const flags of [['-bbox'],['-bbox-layout'],['-layout','-bbox-layout'],['-colspacing','0.3','-bbox']])test(`retained ordered bounds preserve bytes: ${flags.join(' ')}`,async()=>{
  const doc=PdfDocument.create(),page=doc.addPage({width:200,height:200});
  page.drawText('R1',{x:150,y:80,size:10});page.drawText('L1',{x:0,y:80,size:10});page.drawText('R2',{x:150,y:65,size:10});page.drawText('L2',{x:0,y:65,size:10});
  const input=doc.save(),args=[...flags,'input.pdf','-'],expected=await runPdftotextCli(args,new Map([['input.pdf',input]])),f=await fixture(input,args);
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode,expected.exitCode);
  assert.equal(new TextDecoder().decode(joined(f.stdout)),expected.output);assert.equal(new TextDecoder().decode(joined(f.stderr)),expected.stderr);
  assert.deepEqual(f.counts(),{wholeReads:0,payloadWrites:0,published:0});await f.clean();
});

for(const flags of [[],['-remove-hyphens','none'],['-htmlmeta'],['-urls'],['-x','15','-W','90'],['-enc','UTF-16','-eol','dos']])test(`retained logical text preserves bytes: ${flags.join(' ')}`,async()=>{
 const input=pdf(),args=[...flags,'input.pdf','-'],expected=await runPdftotextCli(args,new Map([['input.pdf',input]])),f=await fixture(input,args);
 assert.equal((await createPdftotextCommand().execute(f.context)).exitCode,expected.exitCode);assert.deepEqual(joined(f.stdout),encoded(expected.output,flags.includes('UTF-16')?'UTF-16':'UTF-8'));assert.equal(new TextDecoder().decode(joined(f.stderr)),expected.stderr);
 assert.deepEqual(f.counts(),{wholeReads:0,payloadWrites:0,published:0});await f.clean();
});

for(const flags of [['-layout'],['-layout','-fixed','5'],['-lineprinter'],['-layout','-linespacing','10'],['-layout','-x','15','-W','90'],['-layout','-enc','UTF-16','-eol','dos']])test(`retained layout text preserves bytes: ${flags.join(' ')}`,async()=>{
 const input=pdf(),args=[...flags,'input.pdf','-'],expected=await runPdftotextCli(args,new Map([['input.pdf',input]])),f=await fixture(input,args);
 assert.equal((await createPdftotextCommand().execute(f.context)).exitCode,expected.exitCode);assert.deepEqual(joined(f.stdout),encoded(expected.output,flags.includes('UTF-16')?'UTF-16':'UTF-8'));assert.equal(new TextDecoder().decode(joined(f.stderr)),expected.stderr);
 assert.deepEqual(f.counts(),{wholeReads:0,payloadWrites:0,published:0});await f.clean();
});

for(const flags of [['-tsv'],['-layout','-tsv'],['-tsv','-htmlmeta','-eol','dos'],['-tsv','-cropbox','-r','144','-x','15','-W','90'],['-tsv','-enc','UTF-16']])test(`retained ordered TSV preserves bytes: ${flags.join(' ')}`,async()=>{
 const input=pdf(),args=[...flags,'input.pdf','-'],expected=await runPdftotextCli(args,new Map([['input.pdf',input]])),f=await fixture(input,args);
 assert.equal((await createPdftotextCommand().execute(f.context)).exitCode,expected.exitCode);assert.deepEqual(joined(f.stdout),encoded(expected.output,flags.includes('UTF-16')?'UTF-16':'UTF-8'));assert.equal(new TextDecoder().decode(joined(f.stderr)),expected.stderr);
 assert.deepEqual(f.counts(),{wholeReads:0,payloadWrites:0,published:0});await f.clean();
});

for (const mode of ["-htmlmeta", "-bbox", "-bbox-layout"]) test(`streams metadata without collecting info for ${mode}`, async (t) => {
  const doc = PdfDocument.create(); doc.addPage().drawText("kept", { x: 20, y: 100, size: 12 });
  doc.setMetadata({ title: "<&😀".repeat(4096), author: "", subject: "&subject".repeat(2048), creator: "creator", producer: "producer" });
  const input = doc.save(), args = [mode, "input.pdf", "-"];
  const expected = await runPdftotextCli(args, new Map([["input.pdf", input]]));
  const f = await fixture(input, args);
  t.mock.method(PdfRetainedDocument.prototype, "info", async () => { throw new Error("metadata collection forbidden"); });
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.output); await f.clean();
});

for (const flags of [["-fixed", "8"], ["-layout", "-fixed", "8"], ["-fixed", "4"]]) {
  test(`fixed-pitch columns match Poppler: ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.create();
    const page = doc.addPage([216, 144]);
    page.drawText("left", { x: 20, y: 120, size: 12 });
    page.drawText("right", { x: 130, y: 120, size: 12 });
    const input = doc.save();
    const args = [...flags, "input.pdf", "-"];
    const expected = flags.at(-1) === "4" ? "     left                        right\n\f" : "   left         right\n\f";
    const direct = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    assert.equal(direct.exitCode, 0);
    assert.equal(direct.output, expected);
    const f = await fixture(input, args);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
    await f.clean();
  });
}

// Recorded Poppler 26.12 output for adjacent and occupied fixed-grid columns.
for (const [flags, expected] of [
  [["-fixed", "12"], '  ColAColB\n\n  Left2\n      Right2\n\n\n\n  A<&>"Z\n\f'],
  [["-fixed", "3"], '       ColA            ColB\n\n       Left2           Right2\n\n\n\n       A<&>"Z\n\f'],
  [["-layout"], 'ColA     ColB\n\nLeft2    Right2\n\n\n\nA<&>"Z\n\f'],
  [[], 'ColA\n\nColB\n\nLeft2\n\nRight2\n\nA<&>"Z\n\n\f'],
] as const) test(`fixed-grid adjacency and occupied columns: ${flags.join(" ") || "default"}`, async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/fixed-columns.pdf", import.meta.url));
  const args = ["-f", "1", "-l", "1", ...flags, "input.pdf", "/output.txt"];
  const direct = await runPdftotextCli(args, new Map([["input.pdf", input]]));
  assert.equal(direct.exitCode, 0);
  assert.equal(direct.stderr, "");
  assert.equal(direct.output, expected);
  const f = await fixture(input, args);
  await writeFuseFile(f.fs, "/control", new TextEncoder().encode("UNCHANGED"));
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), expected);
  assert.deepEqual(await readFuseFile(f.fs, "/input.pdf"), new Uint8Array(input));
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/control")), "UNCHANGED");
  assert.equal(joined(f.stdout).length, 0);
  assert.equal(joined(f.stderr).length, 0);
  assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 1 });
  await f.clean();
});

for (const rightX of [100, 130, 180]) test(`layout column gaps match Poppler at x=${rightX}`, async () => {
  const doc = PdfDocument.create();
  const page = doc.addPage([216, 144]);
  page.drawText("left", { x: 20, y: 120, size: 12 });
  page.drawText("right", { x: rightX, y: 120, size: 12 });
  const input = doc.save(), args = ["-layout", "input.pdf", "-"];
  const result = await runPdftotextCli(args, new Map([["input.pdf", input]]));
  assert.equal(result.exitCode, 0);
  assert.equal(result.output, "left   right\n\f");
  const f = await fixture(input, args);
  try {
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), "left   right\n\f");
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 0 });
  } finally { await f.clean(); }
});

test("layout aligns multiple rows using text column widths", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([300, 144]);
  for (const [text, x, y] of [["longer", 20, 120], ["right", 130, 120], ["left", 20, 100], ["next", 130, 100], ["third", 230, 100]] as const) {
    page.drawText(text, { x, y, size: 12 });
  }
  const input = doc.save(), args = ["-layout", "input.pdf", "-"];
  const expected = "longer   right\nleft     next    third\n\f";
  assert.equal((await runPdftotextCli(args, new Map([["input.pdf", input]]))).output, expected);
  const f = await fixture(input, args);
  try {
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
  } finally { await f.clean(); }
});

// Poppler 26.09.0: lines separated by more than 1.5 font sizes form
// independent blocks, which read across rows instead of down columns.
for (const spacing of [15, 18, 18.1, 20]) for (const flags of [[], ["-f", "1", "-l", "1"], ["-f", "1", "-l", "1", "-nopgbrk"]]) {
  test(`logical columns match Poppler at spacing ${spacing}: ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    const left = ["Left one", "Left two", "Left three"], right = ["Right one", "Right two", "Right three"];
    for (let row = 0; row < 3; row++) {
      page.drawText(left[row]!, { x: 20, y: 170 - row * spacing, size: 12 });
      page.drawText(right[row]!, { x: 170, y: 170 - row * spacing, size: 12 });
    }
    doc.addPage([300, 200]).drawText("Second page", { x: 20, y: 170, size: 12 });
    const body = spacing <= 18 ? left.join("\n") + "\n\n" + right.join("\n") : left.flatMap((text, row) => [text, right[row]!]).join("\n\n");
    const expected = body + "\n\n" + (flags.includes("-nopgbrk") ? "" : "\f") + (flags.length ? "" : "Second page\n\n\f");
    const input = doc.save(), args = [...flags, "input.pdf", "-"];
    assert.equal((await runPdftotextCli(args, new Map([["input.pdf", input]]))).output, expected);
    const f = await fixture(input, args);
    try {
      assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
      assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
      assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 0 });
    } finally { await f.clean(); }
  });
}

for (const mode of [[], ["-raw"], ["-layout"], ["-htmlmeta"], ["-x", "1", "-W", "240"]]) {
  test(`ordinary text ignores CropBox: ${mode.join(" ") || "logical"}`, async () => {
    const doc = PdfDocument.create();
    const page = doc.addPage({ width: 200, height: 100 });
    dictSet(page.pageDict, "CropBox", cosArray([20, 10, 180, 90].map(value => cosNumber(value))));
    page.drawText("A", { x: 2, y: 50, size: 12 });
    page.drawText("CroppedWord", { x: 165, y: 50, size: 12 });
    const input = doc.save();
    const baselineArgs = [...mode, "input.pdf", "-"];
    const cropArgs = ["-cropbox", ...baselineArgs];
    const files = new Map([["input.pdf", input]]);
    const baseline = await runPdftotextCli(baselineArgs, files);
    assert.ok(baseline.output.includes("A"));
    assert.ok(baseline.output.includes("Crop"));
    const cropped = await runPdftotextCli(cropArgs, files);
    assert.equal(cropped.exitCode, 0);
    assert.equal(cropped.output, baseline.output);
    const plain = await fixture(input, baselineArgs);
    const crop = await fixture(input, cropArgs);
    assert.equal((await createPdftotextCommand().execute(plain.context)).exitCode, 0);
    assert.equal((await createPdftotextCommand().execute(crop.context)).exitCode, 0);
    assert.deepEqual(joined(crop.stdout), joined(plain.stdout));
    assert.ok(new TextDecoder().decode(joined(crop.stdout)).includes("Crop"));
    await plain.clean();
    await crop.clean();
  });
}

for (const softHyphen of [false, true]) for (const mode of ["none", "soft", "all", "yes", "no", "auto"]) {
  test(`remove-hyphens ${mode} matches Poppler through both APIs (soft=${softHyphen})`, async () => {
    const doc = PdfDocument.create(); const page = doc.addPage();
    page.drawText("hyphen-", { x: 20, y: 80, size: 12 });
    page.drawText("ation", { x: 20, y: 65, size: 12 });
    if (softHyphen) {
      const cmap = doc.cos.allocateObject(cosStream(new TextEncoder().encode(
        "/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n" +
        "1 begincodespacerange\n<00> <FF>\nendcodespacerange\n" +
        "1 beginbfchar\n<2D> <00AD>\nendbfchar\n" +
        "endcmap CMapName currentdict /CMap defineresource pop end end"
      )));
      const font = doc.cos.allocateObject(cosDict({ Type: cosName("Font"), Subtype: cosName("Type1"), BaseFont: cosName("Helvetica"), ToUnicode: cmap }));
      dictSet(page.getResourcesDict(), "Font", cosDict({ F1: font }));
      dictSet(page.dict, "Contents", doc.cos.allocateObject(cosStream(new TextEncoder().encode(
        "BT /F1 12 Tf 20 80 Td (hyphen-) Tj 0 -15 Td (ation) Tj ET"
      ))));
    }
    const input = doc.save(), args = ["-remove-hyphens", mode, "-", "-"];
    const valid = ["none", "soft", "all"].includes(mode);
    const expected = valid ? (mode === "all" || (mode === "soft" && softHyphen) ? "hyphenation\n\n\f" : `hyphen${softHyphen ? "\u00ad" : "-"}\nation\n\n\f`) : "";
    const stderr = valid ? "" : "Command Line Error: Invalid '-remove-hyphens' value\n";
    const f = await fixture(input, args, true);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, valid ? 0 : 99);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
    assert.equal(new TextDecoder().decode(joined(f.stderr)), stderr);
    const result = await runPdftotextCli(args, new Map(), input);
    assert.equal(result.exitCode, valid ? 0 : 99);
    assert.equal(result.output, expected); assert.equal(result.stderr, stderr);
  });
}

for (const [flags, expected] of [
  [[], "dr\n\nop\n\ndi\n\nag\n\non\n\nal\n\nkeep horizontal\n\n\f"],
  [["-raw"], "keep horizontal\nd r o p\nd i a g o n a l\f"],
  [["-nodiag"], "keep horizontal\n\n\f"],
  [["-raw", "-nodiag"], "keep horizontal\f"],
  [["-raw", "-x", "0", "-y", "0", "-W", "300", "-H", "200"], "keep horizontal\nd r o p\nd i a g o n a l\f"],
] as const) {
  test(`Poppler diagonal grouping in memory and retained extraction: ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([300, 200]);
    page.drawText("keep horizontal", { x: 20, y: 150, size: 12 });
    page.drawText("drop diagonal", { x: 20, y: 80, size: 12, rotateRadians: Math.PI / 4 });
    const input = doc.save(), args = [...flags, "input.pdf", "-"];
    const result = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, expected);
    const f = await fixture(input, args);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
    await f.clean();
  });
}

for (const flags of [["-htmlmeta"], ["-raw", "-htmlmeta"], ["-tsv", "-htmlmeta"], ["-bbox"], ["-bbox-layout"]]) {
  test(`HTML metadata matches Poppler ordering and PDF dates: ${flags.join(" ")}`, async () => {
    const doc = PdfDocument.create(); doc.addPage().drawText("Hello", { x: 72, y: 700, size: 10 });
    doc.setMetadata({ title: "Report", subject: "Sales", keywords: "alpha & beta", author: "Jane", creator: "App", producer: "Lib" });
    const info = doc.cos.resolveDict(doc.cos.infoRef!)!;
    dictSet(info, "CreationDate", cosString("D:20240229123456+05'30'"));
    dictSet(info, "ModDate", cosString("D:20250101000000Z"));
    const expected = '<title>Report</title>\n<meta name="Subject" content="Sales"/>\n<meta name="Keywords" content="alpha &amp; beta"/>\n<meta name="Author" content="Jane"/>\n<meta name="Creator" content="App"/>\n<meta name="Producer" content="Lib"/>\n<meta name="CreationDate" content="2024-02-29T12:34:56+05:30"/>\n<meta name="ModDate" content="2025-01-01T00:00:00Z"/>\n';
    const input = doc.save(), args = [...flags, "input.pdf", "-"];
    const direct = await runPdftotextCli(args, new Map([["input.pdf", input]]));
    assert.equal(direct.exitCode, 0);
    assert.ok(direct.output.includes(expected), direct.output);
    const f = await fixture(input, args);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.ok(new TextDecoder().decode(joined(f.stdout)).includes(expected));
    await f.clean();
  });
}

for (const flags of [[], ["-f", "1", "-l", "1"]]) test(`reads tight columns below a centered title: ${flags.join(" ")}`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([612, 792]);
  page.drawText("Centered Title", { x: 250, y: 750, size: 12 });
  const left = [], right = [];
  for (let row = 0; row < 6; row++) {
    left.push(`Left column line ${row + 1} lorem ipsum dolor`);
    right.push(`Right column line ${row + 1} sit amet`);
    page.drawText(left[row]!, { x: 72, y: 720 - row * 14, size: 10 });
    page.drawText(right[row]!, { x: 330, y: 720 - row * 14, size: 10 });
  }
  const input = doc.save(), args = [...flags, "input.pdf", "-"];
  const expected = "Centered Title\n" + left.join("\n") + "\n\n" + right.join("\n") + "\n\n\f";
  assert.equal((await runPdftotextCli(args, new Map([["input.pdf", input]]))).output, expected);
  const f = await fixture(input, args);
  try {
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
  } finally { await f.clean(); }
});

for (const mode of [undefined, "all", "none", "soft"]) for (const raw of [false, true]) {
  test(`hyphen continuations through both APIs (mode=${mode}, raw=${raw})`, async () => {
    const doc = PdfDocument.create();
    const pairs = [["HN", "0-5)."], ["HN", "ABC"], ["hyphen", "ation"], ["caf", "é"]] as const;
    for (const [prefix, continuation] of pairs) {
      const page = doc.addPage([240, 120]);
      page.drawText(`${prefix}-`, { x: 20, y: 80, size: 12 });
      page.drawText(continuation, { x: 20, y: 66, size: 12 });
    }
    const args = [...(raw ? ["-raw"] : []), ...(mode ? ["-remove-hyphens", mode] : []), "-", "-"];
    const expected = pairs.map(([prefix, continuation]) =>
      prefix + (!raw && (mode === undefined || mode === "all") ? "" : "-\n") + continuation + (raw ? "\f" : "\n\n\f")
    ).join("");
    const input = doc.save(), f = await fixture(input, args, true);
    assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
    assert.equal(new TextDecoder().decode(joined(f.stdout)), expected);
    assert.equal(new TextDecoder().decode(joined(f.stderr)), "");
    const result = await runPdftotextCli(args, new Map(), input);
    assert.equal(result.exitCode, 0);
    assert.equal(result.output, expected);
    assert.equal(result.stderr, "");
    await f.clean();
  });
}
