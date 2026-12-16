import { mkdirFusePath, statFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import { FsError } from "safe-bash-contracts/errors";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { decodePng, PdfDocument, PdfRetainedDocument, cosDict, cosString, cosName, cosNumber, cosArray, dictSet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments } from "safe-bash-contracts";
import { createPdftohtmlCommand, createPdftotextCommand, runPdftohtmlCli, runPdftohtmlCliSync } from "./index.js";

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
  const context = { command: "pdftohtml", args: carrier.args, argumentValues: carrier, cwd: "/", env: { TMPDIR: "/scratch" }, fs: guarded,
    stdin: (async function* (): AsyncGenerator<Uint8Array, void, unknown> { if (!stdin) return; const buffer = new Uint8Array(37); for (let at = 0; at < input.length; at += buffer.length) { const size = Math.min(buffer.length, input.length - at); buffer.set(input.subarray(at, at + size)); yield buffer.subarray(0, size); } })(),
    signal: controller.signal, stdout: { async write(bytes: Uint8Array) { await Promise.resolve(); stdout.push(bytes.slice()); } }, stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  return { fs, context, controller, stdout, stderr, counts: () => ({ wholeReads, payloadWrites, published }), async clean() { assert.deepEqual(await readFuseDirectory(fs, "/scratch"), []); } };
}
const joined = (chunks: Uint8Array[]) => new Uint8Array(Buffer.concat(chunks));

for (const mode of [[], ["-xml"]]) for (const [name, dictionary, sample, value] of [
  ["mask0", "/IM true", "00", 255],
  ["mask1", "/IM true", "80", 0],
  ["reverse-mask0", "/IM true /D [1 0]", "00", 255],
  ["gray0", "/CS /G", "00", 0],
] as const) test(`HTML extracts stencil bitmap polarity: ${name}, ${mode}`, async () => {
  const doc = PdfDocument.create();
  doc.addPage([200, 200]).setRawContentStream(`q 20 0 0 20 100 100 cm BI /W 1 /H 1 /BPC 1 ${dictionary} /F /AHx ID ${sample}> EI Q`);
  const input = doc.save(), args = [...mode, "input.pdf", mode.includes("-xml") ? "report.xml" : "report.html"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), "");
  const retained = decodePng(await readFuseFile(f.fs, "/report-1_1.png"));
  assert.equal(retained.width, 1); assert.equal(retained.height, 1);
  assert.deepEqual([...retained.data], [value, value, value, 255]);
  for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
    const files = new Map([["input.pdf", input]]);
    assert.equal((await run(args, files)).exitCode, 0);
    assert.deepEqual(decodePng(files.get("report-1_1.png")!).data, retained.data);
    for (const [file, bytes] of files) if (file !== "input.pdf") assert.deepEqual(await readFuseFile(f.fs, "/" + file), bytes);
  }
  await f.clean();
});

for (const zoom of [undefined, 1, 2]) test(`pdftohtml XML scales page, text, and fonts with zoom ${zoom ?? "default"}`, async () => {
  const doc = PdfDocument.create();
  doc.addPage([612, 792]).drawText("Scaled text", { x: 20, y: 700, size: 12 });
  const scale = zoom ?? 1.5;
  const args = ["-xml", "-stdout", "-i", ...(zoom === undefined ? [] : ["-zoom", String(zoom)]), "/input.pdf"];
  const f = await fixture(doc.save(), args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), "");
  const xml = new TextDecoder().decode(joined(f.stdout));
  assert.ok(xml.includes(`height="${792 * scale}" width="${612 * scale}"`));
  assert.ok(xml.includes(`<fontspec id="0" size="${12 * scale}"`));
  assert.ok(xml.includes(`left="${20 * scale}"`));
  assert.ok(xml.includes("Scaled text</text>"));
  await f.clean();
});

for (const mode of [[], ["-xml"]]) for (const image of [[], ["-i"], ["-dataurls"], ["-fmt", "jpg"]]) {
  test(`retained HTML preserves bytes without whole input reads: ${[...mode, ...image]}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    page.drawText("Hello & café", { x: 10, y: 100, size: 12, font: "Helvetica-BoldOblique" });
    page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
    const input = doc.save(), args = [...mode, ...image, "input.pdf", "-"];
    const expected = await runPdftohtmlCli(args, new Map([["input.pdf", input]])), f = await fixture(input, args);
    assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
    assert.deepEqual(joined(f.stdout), new TextEncoder().encode(expected.stdout));
    assert.deepEqual(joined(f.stderr), new TextEncoder().encode(expected.stderr));
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: image.includes("-i") || image.includes("-dataurls") ? 0 : 1 }); await f.clean();
  });
}

for (const mode of [[], ["-xml"]]) test(`retained HTML preserves nested outlines and skips untitled branches: ${mode}`, async (t) => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Outline", { x: 10, y: 100 });
  const item = (title: string, extra = {}) => cosDict({ Title: cosString(title), Dest: cosArray([cosNumber(0), cosName("Fit")]), ...extra });
  const following = item("Following");
  const hidden = item("", { First: item("Hidden child"), Next: following });
  const parent = item("Parent & 😀 title".repeat(2048), { First: item("Child", { First: item("Grandchild") }), Next: hidden });
  dictSet(doc.cos.resolveDict(doc.cos.rootRef)!, "Outlines", cosDict({ First: parent }));
  const input = doc.save(), args = [...mode, "input.pdf", "-"];
  const expected = await runPdftohtmlCli(args, new Map([["input.pdf", input]])), f = await fixture(input, args);
  t.mock.method(PdfRetainedDocument.prototype, "outlineDetails", () => { throw new Error("whole outline title forbidden"); });
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.stdout); await f.clean();
});

for (const encoding of ["UTF-8", "ASCII7", "Latin1", "UTF-16", "Symbol", "ZapfDingbats"]) test(`retained HTML publishes encoded files and image siblings (${encoding})`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 200]); doc.setMetadata({ title: "café & résumé" });
  page.drawText("café & ligature ﬁ", { x: 10, y: 100 });
  page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  const input = doc.save(), args = ["-enc", encoding, "input.pdf", "sub/report.html"], files = new Map([["input.pdf", input]]);
  const expected = await runPdftohtmlCli(args, files), f = await fixture(input, args); await mkdirFusePath(f.fs, "/sub");
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  for (const [name, bytes] of files) if (name !== "input.pdf") assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes);
  assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 4 }); await f.clean();
});
test("retained HTML keeps input identity when an extracted image replaces the input name", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
  page.drawText("Retained input", { x: 10, y: 100 }); page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  const input = doc.save(), args = ["output-1_1.png", "output.html"], files = new Map([["output-1_1.png", input]]);
  const expected = await runPdftohtmlCli(args, files), f = await fixture(input, args); await writeFuseFile(f.fs, "/output-1_1.png", input);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(f.fs, "/" + name), bytes); await f.clean();
});
test("retained HTML reads reused stdin chunks with passwords and selected pages", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("first", { x: 10, y: 100 }); doc.addPage().drawText("second", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { userPassword: "reader", ownerPassword: "owner" } }), args = ["-upw", "reader", "-f", "2", "-l", "2", "-zoom", "1.5", "-", "-"];
  const expected = await runPdftohtmlCli(args, new Map([["-", input]])), f = await fixture(input, args, true);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.stdout); await f.clean();
});

for (const args of [["-f", "9", "input.pdf", "-"], ["-fmt", "bad", "input.pdf"], ["-enc", "bad", "input.pdf"], ["missing.pdf", "-"]]) test(`retained HTML preserves diagnostics: ${args}`, async () => {
  const doc = PdfDocument.create(); doc.addPage(); const input = doc.save(), files = new Map([["input.pdf", input]]);
  const expected = await runPdftohtmlCli(args, files), f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), expected.stderr);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.stdout);
});
for (const input of [new Uint8Array(), new TextEncoder().encode("not a PDF")]) test(`retained HTML preserves malformed input diagnostics (${input.length})`, async () => {
  const args = ["input.pdf", "-"], expected = await runPdftohtmlCli(args, new Map([["input.pdf", input]])), f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), `pdftohtml: 'input.pdf': ${expected.stderr}`); await f.clean();
});
// Poppler documents -q as "don't print any messages or errors". Quiet mode
// suppresses diagnostics without changing statuses, publication, or cleanup.
for (const quiet of [false, true]) for (const kind of ["missing", "password", "permission", "range", "parse", "empty stdin"]) {
  test(`retained HTML error diagnostics honor quiet=${quiet}: ${kind}`, async () => {
    const doc = PdfDocument.create(); doc.addPage();
    const input = kind === "parse" ? new TextEncoder().encode("not a PDF")
      : kind === "empty stdin" ? new Uint8Array()
      : doc.save(kind === "password" || kind === "permission"
        ? { encrypt: { userPassword: "reader", ownerPassword: "owner", permissions: { copy: false } } } : {});
    const path = kind === "missing" ? "missing.pdf" : kind === "empty stdin" ? "-" : "input.pdf";
    const args = [...(quiet ? ["-q"] : []), ...(kind === "range" ? ["-f", "9"] : []),
      ...(kind === "permission" ? ["-upw", "reader"] : []), "-noframes", path, "output.html"];
    const f = await fixture(input, args, kind === "empty stdin");
    await writeFuseFile(f.fs, "/output.html", new TextEncoder().encode("old output"));
    assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, kind === "range" ? 99 : 1);
    const stderr = new TextDecoder().decode(joined(f.stderr));
    if (quiet) assert.equal(stderr, "");
    else if (kind === "parse") assert.equal(stderr, "pdftohtml: 'input.pdf': PDF Error: Invalid PDF header: missing %PDF- signature\n");
    else assert.equal(stderr, kind === "password" ? "Command Line Error: Incorrect password\n"
      : kind === "permission" ? "Permission Error: Copying of text from this document is not allowed.\n"
      : kind === "range" ? "Command Line Error: Wrong page range given: the first page (9) can not be after the last page (1).\n"
      : `I/O Error: Couldn't open file '${path}'\n`);
    assert.equal(joined(f.stdout).length, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.html")), "old output");
    assert.deepEqual(await readFuseFile(f.fs, "/input.pdf"), input);
    assert.deepEqual(f.counts(), { wholeReads: 0, payloadWrites: 0, published: 0 });
    await f.clean();
  });
}
for (const quiet of [false, true]) test(`retained HTML output errors honor quiet=${quiet}`, async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("preserve output", { x: 10, y: 100 });
  const f = await fixture(doc.save(), [...(quiet ? ["-q"] : []), "-noframes", "input.pdf", "output.html"]);
  await writeFuseFile(f.fs, "/output.html", new TextEncoder().encode("old output"));
  f.context.fs = new Proxy(f.context.fs, { get(target, key) {
    if (key === "publish") return async () => { throw new FsError("EIO"); };
    return Reflect.get(target, key);
  } });
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), quiet ? "" : "I/O Error: Couldn't open html file 'output.html'\n");
  assert.equal(joined(f.stdout).length, 0);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.html")), "old output");
  await f.clean();
});
for (const quiet of [false, true]) test(`retained HTML progress honors quiet=${quiet} while publishing`, async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("converted text", { x: 10, y: 100 });
  const f = await fixture(doc.save(), [...(quiet ? ["-q"] : []), "-c", "-noframes", "input.pdf", "output.html"]);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), "");
  assert.equal(new TextDecoder().decode(joined(f.stdout)), quiet ? "" : "Page-1\n");
  assert.ok(new TextDecoder().decode(await readFuseFile(f.fs, "/output.html")).includes("converted text"));
  await f.clean();
});

test("retained HTML cancellation while publishing a data URL releases staged images", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([20, 20]);
  page.drawImage(doc.embedRgbImage(1, 1, Uint8Array.of(255, 0, 0)), { x: 0, y: 0, width: 8, height: 8 });
  const f = await fixture(doc.save(), ["-dataurls", "input.pdf", "-"]);
  const reason = new Error("cancel Base64 image");
  let cancelled = false;
  f.context.stdout.write = async bytes => {
    if (new TextDecoder().decode(bytes).includes(";base64,")) { cancelled = true; f.controller.abort(reason); }
    await Promise.resolve();
  };
  await assert.rejects(async () => createPdftohtmlCommand().execute(f.context), error => error === reason);
  assert.ok(cancelled);
  await f.clean();
});

test("retained HTML cancellation at a slow sink releases staged outputs", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("cancel output", { x: 10, y: 100 });
  const f = await fixture(doc.save(), ["input.pdf", "-"]), reason = new Error("cancel HTML sink"); let writes = 0;
  f.context.stdout.write = async () => { writes++; f.controller.abort(reason); await Promise.resolve(); };
  await assert.rejects(async () => createPdftohtmlCommand().execute(f.context), error => error === reason);
  assert.equal(writes, 1); await f.clean();
});
test("retained HTML failed publication keeps the destination and removes staging", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("publish", { x: 10, y: 100 });
  const f = await fixture(doc.save(), ["input.pdf", "out.html"]); await writeFuseFile(f.fs, "/out.html", new TextEncoder().encode("existing"));
  f.context.fs = new Proxy(f.context.fs, { get(target, key) { if (key === "publish") return async () => { throw new FsError("EIO"); }; return Reflect.get(target, key); } });
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), "I/O Error: Couldn't open html file 'out.html'\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/out.html")), "existing"); await f.clean();
});
test("retained HTML enforces configured input limits before payload reads", async () => {
  const doc = PdfDocument.create(); doc.addPage(); const input = doc.save(), f = await fixture(input, ["input.pdf", "-"]);
  await assert.rejects(async () => createPdftohtmlCommand({ limits: { maxInputBytes: input.length - 1 } }).execute(f.context), { code: "EFBIG" });
  assert.equal(f.stdout.length, 0); await f.clean();
});
test("retained HTML publishes a replaced input before later image map entries", async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
  page.drawText("replace input", { x: 10, y: 100 }); page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  const input = doc.save(), f = await fixture(input, ["report.html", "report.html"]); await writeFuseFile(f.fs, "/report.html", input);
  const published: string[] = [], original = f.context.fs;
  f.context.fs = new Proxy(original, { get(target, key) {
    if (key === "publish") return async (...args: Parameters<NonNullable<FuseFileSystem["publish"]>>) => { published.push("/"+new TextDecoder().decode(args[1])); return original.publish!(...args); };
    return Reflect.get(target, key);
  } });
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.deepEqual(published, ["/report.html", "/report-1_1.png", "/report_ind.html", "/reports.html"]); await f.clean();
});

for (const title of ["", "café & <title>".repeat(1024)]) test(`retained HTML streams the selected metadata title (${title.length})`, async t => {
  const doc = PdfDocument.create(); doc.addPage(); doc.setMetadata({ title });
  dictSet(doc.cos.resolveDict(doc.cos.infoRef)!, "Unrelated", cosString("ignored".repeat(8192)));
  const input = doc.save(), args = ["input.pdf", "-"], expected = await runPdftohtmlCli(args, new Map([["input.pdf", input]])), f = await fixture(input, args);
  t.mock.method(PdfRetainedDocument.prototype, "info", async () => { throw new Error("whole metadata map forbidden"); });
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, expected.exitCode);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.stdout); await f.clean();
});

test("retained HTML reports empty implicit stdin as an input error", async () => {
  const f = await fixture(new Uint8Array(), []);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 1);
  assert.equal(new TextDecoder().decode(joined(f.stderr)), "I/O Error: Couldn't open file '-'\n");
  await f.clean();
});

for (const mode of [[], ["-xml"]]) for (const nodrm of [false, true]) test(`HTML copy permission: mode=${mode}, nodrm=${nodrm}`, async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected text", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { userPassword: "", ownerPassword: "owner", permissions: { copy: false } } });
  const args = [...mode, "-stdout", "-i", ...(nodrm ? ["-nodrm"] : []), "/input.pdf"];
  const f = await fixture(input, args);
  const result = await createPdftohtmlCommand().execute(f.context);
  assert.equal(result.exitCode, nodrm ? 0 : 1);
  const stdout = new TextDecoder().decode(joined(f.stdout)), stderr = new TextDecoder().decode(joined(f.stderr));
  assert.equal(stderr, nodrm ? "" : "Permission Error: Copying of text from this document is not allowed.\n");
  if (nodrm) assert.ok(stdout.includes("Protected text")); else assert.equal(stdout, "");
  const buffered = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
  assert.equal(buffered.exitCode, result.exitCode); assert.equal(buffered.stderr, stderr);
  if (nodrm) assert.ok(buffered.stdout.includes("Protected text")); else assert.equal(buffered.stdout, "");
  await f.clean();
});

test("HTML copy protection preserves existing output and cleans staging", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected text", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { userPassword: "", ownerPassword: "owner", permissions: { copy: false } } });
  const f = await fixture(input, ["/input.pdf", "/output.txt"]);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 1);
  assert.equal(new TextDecoder().decode(await readFuseFile(f.fs, "/output.txt")), "old output");
  assert.equal(f.counts().published, 0); await f.clean();
});

test("HTML accepts the owner password and pdftotext ignores copy restrictions", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Protected text", { x: 10, y: 100 });
  const input = doc.save({ encrypt: { userPassword: "", ownerPassword: "owner", permissions: { copy: false } } });
  for (const command of [createPdftohtmlCommand(), createPdftotextCommand()]) {
    const args = command.name === "pdftohtml" ? ["-opw", "owner", "-xml", "-stdout", "-i", "/input.pdf"] : ["/input.pdf", "-"];
    const f = await fixture(input, args);
    assert.equal((await command.execute(f.context)).exitCode, 0);
    assert.ok(new TextDecoder().decode(joined(f.stdout)).includes("Protected text"));
    assert.equal(f.stderr.length, 0);
  }
});

for (const mode of [[], ["-xml"]]) for (const hidden of [false, true]) test(`HTML clipping-only text: mode=${mode}, hidden=${hidden}`, async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-text_clip_cff_cid.pdf", import.meta.url));
  const args = [...mode, "-stdout", "-i", "-zoom", "1.5", ...(hidden ? ["-hidden"] : []), "/input.pdf"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stdout)).includes("ABC123"), hidden);
  assert.equal(f.stderr.length, 0);
  const buffered = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
  assert.equal(buffered.exitCode, 0);
  assert.equal(buffered.stdout.includes("ABC123"), hidden);
  await f.clean();
});

test("pdftotext preserves clipping-only text", async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-text_clip_cff_cid.pdf", import.meta.url));
  const f = await fixture(input, ["/input.pdf", "-"]);
  assert.equal((await createPdftotextCommand().execute(f.context)).exitCode, 0);
  assert.ok(new TextDecoder().decode(joined(f.stdout)).includes("ABC123"));
  await f.clean();
});

for (const noRoundCoord of [false, true]) test(`pdftohtml XML coordinate precision: noroundcoord=${noRoundCoord}`, async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/pdfjs-bug1873345.pdf", import.meta.url));
  const args = ["-xml", "-stdout", "-i", "-zoom", "1.5", "-l", "1", ...(noRoundCoord ? ["-noroundcoord"] : []), "/input.pdf"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(f.stderr.length, 0);
  const xml = new TextDecoder().decode(joined(f.stdout));
  assert.ok(xml.includes(noRoundCoord ? 'left="419.455500"' : 'left="419"'));
  const firstText = xml.slice(xml.indexOf("<text "), xml.indexOf(">", xml.indexOf("<text ")));
  for (const attribute of ["top", "left", "width", "height"]) {
    const value = firstText.split(`${attribute}="`)[1]!.split('"')[0]!;
    assert.equal(value.includes("."), noRoundCoord);
    if (noRoundCoord) assert.equal(value.split(".")[1]!.length, 6);
  }
  const buffered = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
  assert.equal(buffered.exitCode, 0);
  assert.equal(buffered.stdout, xml);
  await f.clean();
});

for (const mode of [[], ["-xml"]]) for (const hidden of [false, true]) test(`HTML text rendering modes: mode=${mode}, hidden=${hidden}`, async () => {
  const doc = PdfDocument.create(), page = doc.addPage([200, 400]);
  page.drawText("Font", { x: 10, y: 20 });
  page.setRawContentStream(new TextEncoder().encode(Array.from({ length: 8 }, (_, rendering) =>
    `BT /F1 12 Tf ${rendering} Tr 10 ${30 + rendering * 40} Td (Mode${rendering}) Tj ET`).join("\n")));
  const input = doc.save(), args = [...mode, "-stdout", "-i", ...(hidden ? ["-hidden"] : []), "/input.pdf"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  const buffered = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
  assert.equal(buffered.exitCode, 0);
  for (const output of [new TextDecoder().decode(joined(f.stdout)), buffered.stdout]) {
    for (let rendering = 0; rendering < 8; rendering++) {
      assert.equal(output.includes(`Mode${rendering}`), hidden || (rendering !== 3 && rendering !== 7), `rendering mode ${rendering}`);
    }
  }
  await f.clean();
});

test("pdftohtml consumes the word-break threshold before the PDF operand", async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/qpdf-form-xobjects-no-resources.pdf", import.meta.url));
  const f = await fixture(input, ["-xml", "-stdout", "-i", "-zoom", "1.5", "-wbt", "5", "/input.pdf"]);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(f.stderr.length, 0);
  const xml = new TextDecoder().decode(joined(f.stdout));
  for (const text of ["Page", "FX1", "FX2"]) assert.ok(xml.includes(text));
  await f.clean();
});

for (const mode of [[], ["-xml"]]) for (const [threshold, expected] of [[undefined, "A B C"], [5, "A B C"], [50, "ABC"], [0, "A B C"]] as const) {
  test(`pdftohtml word grouping: mode=${mode}, threshold=${threshold ?? "default"}`, async () => {
    const doc = PdfDocument.create(), page = doc.addPage([200, 200]);
    page.drawText("A", { x: 10, y: 100, size: 12 });
    page.setRawContentStream(new TextEncoder().encode("BT /F1 12 Tf 10 100 Td [(A) -150 (B) -350 (C)] TJ ET"));
    const input = doc.save();
    const args = [...mode, "-stdout", "-i", ...(threshold === undefined ? [] : ["-wbt", String(threshold)]), "/input.pdf"];
    const f = await fixture(input, args);
    assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
    assert.equal(f.stderr.length, 0);
    const retained = new TextDecoder().decode(joined(f.stdout));
    const buffered = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
    assert.equal(buffered.exitCode, 0);
    for (const output of [retained, buffered.stdout]) {
      // Inferred spaces remain in flowing text; positioned XML keeps the
      // individual word origins rather than substituting browser spaces.
      if (mode.length) {
        const words = expected.split(" ");
        assert.equal(output.split("<text ").length - 1, words.length);
        for (const word of words) assert.ok(output.includes(`>${word}</text>`));
      } else assert.ok(output.includes(`${expected}<br/>`));
    }
    await f.clean();
  });
}

for (const single of [false, true]) for (const stdout of [false, true]) test(`pdftohtml HTML structure: single=${single}, stdout=${stdout}`, async () => {
  const input = await readFile(new URL("../../pdf-ast/src/fixtures/qpdf-form-xobjects-no-resources.pdf", import.meta.url));
  const args = ["-i", "-zoom", "1.5", ...(single ? ["-s"] : []), ...(stdout ? ["-stdout"] : []), "/input.pdf", "/output.html"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(f.stderr.length, 0);
  const output = single ? "/output-html.html" : "/outputs.html";
  const html = new TextDecoder().decode(stdout ? joined(f.stdout) : await readFuseFile(f.fs, output));
  assert.equal(html.includes("position:absolute"), single);
  assert.equal(html.includes('<div class="page"'), single);
  for (const text of ["Page", "FX1", "FX2"]) assert.ok(html.includes(single ? `>${text}</p>` : `${text}<br/>`));
  const files = new Map([["/input.pdf", input]]);
  const buffered = await runPdftohtmlCli(args, files);
  assert.equal(buffered.exitCode, 0);
  assert.equal(stdout ? buffered.stdout : new TextDecoder().decode(files.get(output)), html);
  await f.clean();
});

for (const stdout of [false, true]) test(`complex HTML publishes frames and pages with stdout=${stdout}`, async () => {
  const input = new Uint8Array(await readFile(new URL("../../pdf-ast/src/fixtures/qpdf-form-xobjects-no-resources.pdf", import.meta.url)));
  const f = await fixture(input, ["-c", ...(stdout ? ["-stdout"] : []), "-i", "-zoom", "1.5", "/input.pdf"]);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), "Page-1\n");
  assert.equal(new TextDecoder().decode(joined(f.stderr)), "");
  const frames = new TextDecoder().decode(await readFuseFile(f.fs, "/input.html"));
  assert.ok(frames.includes('src="input_ind.html"'));
  assert.ok(frames.includes('src="input-1.html"'));
  const navigation = new TextDecoder().decode(await readFuseFile(f.fs, "/input_ind.html"));
  assert.ok(navigation.includes('href="input-1.html" target="contents"'));
  const page = new TextDecoder().decode(await readFuseFile(f.fs, "/input-1.html"));
  for (const text of ["Page", "FX1", "FX2", 'position:absolute', 'width:918px']) assert.ok(page.includes(text), text);
  assert.deepEqual(await readFuseFile(f.fs, "/input.pdf"), input);
  await f.clean();
});

for (const flags of [[], ["-noframes"], ["-q"], ["-dataurls"], ["-xml"]]) test(`complex HTML respects ranges, output directories and ${flags}`, async () => {
  const doc = PdfDocument.create();
  doc.addPage().drawText("Excluded", { x: 20, y: 100 });
  for (const text of ["Second", "Third"]) {
    const page = doc.addPage([200, 300]);
    page.drawText(text, { x: 20, y: 100 });
    page.drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 10, y: 10, width: 5, height: 5 });
  }
  const input = doc.save();
  const args = ["-c", ...flags, "-f", "2", "-l", "3", "/input.pdf", "/sub/report & title.html"];
  const f = await fixture(input, args); await mkdirFusePath(f.fs, "/sub");
  const files = new Map([["/input.pdf", input]]);
  const expected = await runPdftohtmlCli(args, files);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.equal(new TextDecoder().decode(joined(f.stdout)), flags.includes("-q") || flags.includes("-xml") ? "" : "Page-2\nPage-3\n");
  assert.equal(new TextDecoder().decode(joined(f.stdout)), expected.stdout);
  for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(f.fs, name), bytes, name);
  const names = (await readFuseDirectory(f.fs, "/sub")).map(entry => new TextDecoder().decode(entry.name));
  assert.ok(!names.includes("report & title-1.html"));
  if (!flags.includes("-xml") && !flags.includes("-noframes")) {
    const frames = new TextDecoder().decode(await readFuseFile(f.fs, "/sub/report & title.html"));
    assert.ok(frames.includes('src="report &amp; title-2.html"'));
    const second = new TextDecoder().decode(await readFuseFile(f.fs, "/sub/report & title-2.html"));
    assert.ok(second.includes("Second"));
    assert.ok(!second.includes("Third"));
    assert.ok(!second.includes("Excluded"));
    if (!flags.includes("-dataurls")) assert.ok(names.includes("report & title002.png"));
  }
  await f.clean();
});

for (const mode of [[], ["-xml"], ["-s"], ["-c"], ["-c", "-noframes"]]) {
  test(`pdftohtml preserves literal space runs: ${mode}`, async () => {
    const doc = PdfDocument.create();
    doc.addPage().drawText("Total:     42 items & code:  x   y", { x: 72, y: 710, size: 12 });
    const args = [...mode, "-i", "-stdout", "/input.pdf"];
    const expected = mode.includes("-xml") ? "Total:     42 items &amp; code:  x   y"
      : "Total: &#160; &#160; 42 items &amp; code: &#160;x &#160; y";
    const f = await fixture(doc.save(), args);
    assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
    const outputPath = mode.includes("-c") ? mode.includes("-noframes") ? "/input.html" : "/input-1.html" : undefined;
    assert.ok(new TextDecoder().decode(outputPath ? await readFuseFile(f.fs, outputPath) : joined(f.stdout)).includes(expected));
    const files = new Map([["/input.pdf", doc.save()]]);
    const result = await runPdftohtmlCli(args, files);
    assert.equal(result.exitCode, 0);
    assert.ok((outputPath ? new TextDecoder().decode(files.get(outputPath)) : result.stdout).includes(expected));
    await f.clean();
  });
}

for (const mode of [[], ["-xml"], ["-s"], ["-c"], ["-c", "-noframes"]]) {
  test(`pdftohtml isolates extracted images by output base: ${mode}`, async () => {
    const doc = PdfDocument.create();
    for (let page = 0; page < 2; page++) {
      doc.addPage([8, 8]).drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, page, 0])), { x: 0, y: 0, width: 8, height: 8 });
    }
    const input = doc.save(), f = await fixture(input, []), files = new Map([["/input.pdf", input]]);
    await mkdirFusePath(f.fs, "/sub");
    for (const base of ["a", 'b & "title"']) {
      const args = [...mode, "/input.pdf", `/sub/${base}`];
      const carrier = createCommandArguments(args);
      assert.equal((await createPdftohtmlCommand().execute({ ...f.context, args: carrier.args, argumentValues: carrier })).exitCode, 0);
      const result = await runPdftohtmlCli(args, files);
      assert.equal(result.exitCode, 0, result.stderr);
      const escaped = base === "a" ? "a" : "b &amp; &quot;title&quot;";
      for (const page of [1, 2]) {
        const suffix = mode.includes("-xml") ? ".xml" : mode.includes("-s") ? "-html.html" : mode.includes("-c") && !mode.includes("-noframes") ? `-${page}.html` : mode.length === 0 ? "s.html" : ".html";
        for (const output of [await readFuseFile(f.fs, `/sub/${base}${suffix}`), files.get(`/sub/${base}${suffix}`)!]) {
          assert.ok(new TextDecoder().decode(output).includes(`src="${escaped}${mode.includes("-s") || mode.includes("-c") ? String(page).padStart(3, "0") : `-${page}_1`}.png"`));
        }
      }
    }
    for (const base of ["a", 'b & "title"']) for (const page of [1, 2]) {
      const name = `/sub/${base}${mode.includes("-s") || mode.includes("-c") ? String(page).padStart(3, "0") : `-${page}_1`}.png`;
      assert.deepEqual(await readFuseFile(f.fs, name), files.get(name));
    }
    await f.clean();
  });
}

for (const firstPage of [1, 2]) test(`XML fonts are document-wide and only declared when used, starting at page ${firstPage}`, async () => {
  const doc = PdfDocument.create();
  const first = doc.addPage();
  first.drawText("Heading", { x: 72, y: 760, size: 18, font: "Times-Bold" });
  first.drawText("Body", { x: 72, y: 730, size: 12 });
  const second = doc.addPage();
  second.drawText("More body", { x: 72, y: 760, size: 12 });
  second.drawText("Note", { x: 72, y: 730, size: 12, font: "Helvetica-Oblique" });
  doc.addPage().drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
  doc.addPage();
  const input = doc.save(), args = ["-xml", "-i", "-stdout", "-f", String(firstPage), "/input.pdf"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  const buffered = await runPdftohtmlCli(args, new Map([["/input.pdf", input]]));
  assert.equal(buffered.exitCode, 0);
  for (const xml of [new TextDecoder().decode(joined(f.stdout)), buffered.stdout]) {
    const pages = xml.split("<page ").slice(1);
    const specs = (page: string) => page.split("<fontspec ").slice(1).map(part => part.split("/>")[0]);
    assert.deepEqual(specs(pages[0]!), firstPage === 1 ? [
      'id="0" size="27" family="Times" color="#000000"',
      'id="1" size="18" family="Helvetica" color="#000000"',
    ] : [
      'id="0" size="18" family="Helvetica" color="#000000"',
      'id="1" size="18" family="Helvetica" color="#000000"',
    ]);
    const secondPage = pages[2 - firstPage]!;
    if (firstPage === 1) assert.deepEqual(specs(secondPage), ['id="2" size="18" family="Helvetica" color="#000000"']);
    assert.ok(secondPage.includes(`font="${2 - firstPage}">More body</text>`));
    assert.ok(secondPage.includes(`font="${3 - firstPage}"><i>Note</i></text>`));
    for (const page of pages.slice(3 - firstPage)) assert.deepEqual(specs(page), []);
  }
  await f.clean();
});

for (const firstPage of [1, 2]) test(`default HTML publishes flowing frames for page range starting at ${firstPage}`, async () => {
  const doc = PdfDocument.create();
  doc.addPage().drawText("First body", { x: 20, y: 100 });
  doc.addPage().drawText("Second body", { x: 20, y: 100 });
  const input = doc.save();
  const args = ["-q", "-f", String(firstPage), "/input.pdf", "/sub/report & title.html"];
  const f = await fixture(input, args); await mkdirFusePath(f.fs, "/sub");
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  assert.deepEqual((await readFuseDirectory(f.fs, "/sub")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["report & title.html", "report & title_ind.html", "report & titles.html"]);
  const frames = new TextDecoder().decode(await readFuseFile(f.fs, "/sub/report & title.html"));
  assert.ok(frames.includes('<frameset cols="100,*">'));
  assert.ok(frames.includes('src="report &amp; title_ind.html"'));
  assert.ok(frames.includes('src="report &amp; titles.html"'));
  const index = new TextDecoder().decode(await readFuseFile(f.fs, "/sub/report & title_ind.html"));
  for (let page = firstPage; page <= 2; page++) assert.ok(index.includes(`href="report &amp; titles.html#${page}" target="contents"`));
  assert.equal(index.includes("#1"), firstPage === 1);
  const content = new TextDecoder().decode(await readFuseFile(f.fs, "/sub/report & titles.html"));
  assert.ok(content.includes('id="page2"'));
  assert.ok(content.includes("Second body"));
  assert.equal(content.includes("First body"), firstPage === 1);
  const files = new Map([["/input.pdf", input]]);
  assert.equal((await runPdftohtmlCli(args, files)).exitCode, 0);
  for (const [name, bytes] of files) assert.deepEqual(await readFuseFile(f.fs, name), bytes);
  await f.clean();
});

test("default HTML with noframes keeps one flowing document", async () => {
  const doc = PdfDocument.create(); doc.addPage().drawText("Body", { x: 20, y: 100 });
  const input = doc.save(), args = ["-noframes", "/input.pdf"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  const files = new Map([["/input.pdf", input]]);
  assert.equal((await runPdftohtmlCli(args, files)).exitCode, 0);
  assert.deepEqual([...files.keys()], ["/input.pdf", "/input.html"]);
  const content = await readFuseFile(f.fs, "/input.html");
  assert.deepEqual(content, files.get("/input.html"));
  assert.ok(new TextDecoder().decode(content).includes("Body<br/>"));
  assert.equal((await readFuseDirectory(f.fs, "/")).filter(entry => new TextDecoder().decode(entry.name).endsWith(".html")).length, 1);
  await f.clean();
});

for (const output of [undefined, "/out", "/out.html"]) test(`pdftohtml -s publishes Poppler filenames: ${output}`, async () => {
  const doc = PdfDocument.create();
  doc.addPage().drawText("First page", { x: 10, y: 100 }); doc.addPage().drawText("Second page", { x: 10, y: 100 });
  const input = doc.save(), args = ["-q", "-s", "-i", "/input.pdf", ...(output ? [output] : [])];
  const stem = output ? "/out" : "/input";
  const files = new Map([["/input.pdf", input]]);
  assert.equal((await runPdftohtmlCli(args, files)).exitCode, 0);
  assert.deepEqual([...files.keys()].sort(), ["/input.pdf", stem + "-html.html", stem + "s.html"].sort());
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  for (const name of [stem + "-html.html", stem + "s.html"]) {
    const html = new TextDecoder().decode(await readFuseFile(f.fs, name));
    assert.equal(html, new TextDecoder().decode(files.get(name)));
    assert.equal(html.includes("First page"), name.endsWith("-html.html"));
    assert.equal(html.includes("Second page"), name.endsWith("-html.html"));
  }
  await assert.rejects(statFusePath(f.fs, stem + ".html"));
  await f.clean();
});

for (const route of ["retained", "async", "sync"]) for (const firstPage of [1, 2, 3]) {
  test(`XML fonts are declared once in first-use order (${route}, first page ${firstPage})`, async () => {
    const doc = PdfDocument.create(), first = doc.addPage([200, 200]), second = doc.addPage([200, 200]);
    first.drawText("Chapter One", { x: 10, y: 170, size: 18, font: "Times-Bold" });
    first.drawText("Body text", { x: 10, y: 140, size: 12 });
    second.drawText("Second page body", { x: 10, y: 170, size: 12 });
    second.drawText("Italic note", { x: 10, y: 140, size: 12, font: "Helvetica-Oblique" });
    doc.addPage([200, 200]).drawImage(doc.embedRgbImage(1, 1, new Uint8Array([255, 0, 0])), { x: 0, y: 0, width: 8, height: 8 });
    doc.addPage([200, 200]);
    const input = doc.save(), args = ["-xml", "-i", "-stdout", "-f", String(firstPage), "input.pdf"];
    let xml: string;
    if (route === "retained") {
      const f = await fixture(input, args);
      assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
      xml = new TextDecoder().decode(joined(f.stdout));
      await f.clean();
    } else {
      const files = new Map([["input.pdf", input]]);
      const result = route === "async" ? await runPdftohtmlCli(args, files) : runPdftohtmlCliSync(args, files);
      assert.equal(result.exitCode, 0);
      xml = result.stdout;
    }
    const pages = xml.split("<page ").slice(1);
    const specs = (page: string) => page.split("\n").map(line => line.trim()).filter(line => line.startsWith("<fontspec "));
    const spec = (id: number, size: number, family: string) => `<fontspec id="${id}" size="${size}" family="${family}" color="#000000"/>`;
    assert.equal(pages.length, 5 - firstPage);
    if (firstPage === 1) {
      assert.deepEqual(specs(pages[0]!), [spec(0, 27, "Times"), spec(1, 18, "Helvetica")]);
      assert.ok(pages[0]!.includes('font="0"><b>Chapter One</b></text>'));
      assert.ok(pages[0]!.includes('font="1">Body text</text>'));
      assert.deepEqual(specs(pages[1]!), [spec(2, 18, "Helvetica")]);
      assert.ok(pages[1]!.includes('font="1">Second page body</text>'));
      assert.ok(pages[1]!.includes('font="2"><i>Italic note</i></text>'));
    } else if (firstPage === 2) {
      assert.deepEqual(specs(pages[0]!), [spec(0, 18, "Helvetica"), spec(1, 18, "Helvetica")]);
      assert.ok(pages[0]!.includes('font="0">Second page body</text>'));
      assert.ok(pages[0]!.includes('font="1"><i>Italic note</i></text>'));
    }
    for (const page of pages.slice(-2)) {
      assert.deepEqual(specs(page), []);
      assert.ok(!page.includes("<text "));
    }
  });
}

for (const noRoundCoord of [false, true]) test(`Meiryo HTML caps font metrics without changing text bounds (${noRoundCoord})`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/meiryo-metrics.pdf", import.meta.url)));
  const args = ["-xml", "-stdout", "-i", ...(noRoundCoord ? ["-noroundcoord"] : []), "/input.pdf"];
  const f = await fixture(input, args);
  assert.equal((await createPdftohtmlCommand().execute(f.context)).exitCode, 0);
  const outputs = [new TextDecoder().decode(joined(f.stdout))];
  for (const run of [runPdftohtmlCli, runPdftohtmlCliSync]) {
    const result = await run(args, new Map([["/input.pdf", input]]));
    assert.equal(result.exitCode, 0);
    outputs.push(result.stdout);
  }
  for (const xml of outputs) {
    for (const [top, width] of [[9.15, 255.603515], [54.15, 567], [99.15, 476.982422]] as const) assert.ok(xml.includes(`top="${noRoundCoord ? top.toFixed(6) : Math.round(top)}" left="${noRoundCoord ? "15.000000" : "15"}" width="${noRoundCoord ? width.toFixed(6) : Math.round(width)}" height="${noRoundCoord ? "39.150000" : "39"}"`), xml);
  }
  const word = PdfDocument.load(input).extractPage(0).blocks[0]!.lines[0]!.words[0]!;
  assert.ok(Math.abs((word.bbox[3] - word.bbox[1]) * 1.5 - 40.5) < 0.000001);
  assert.deepEqual(await readFuseFile(f.fs, "/input.pdf"), input);
  await f.clean();
});
