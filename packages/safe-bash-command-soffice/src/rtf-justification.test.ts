import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedRtfText } from "./retained-rtf.js";
import fixtures from "./fixtures/rtf-justification.json" with {type: "json"};

async function convert(rtf: string, route: "sync" | "async" | "file" | "command") {
  const input = new TextEncoder().encode(rtf), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks}) :
        await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...sinks});
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/input.pdf");
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(output);
  assert.equal(pdf.pageCount, 1);
  const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
  const lines = new Map<number, (typeof glyphs)[number][]>();
  for (const glyph of glyphs) {
    if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
    lines.get(glyph.baselineY)!.push(glyph);
  }
  return [...lines.values()].map(line => ({
    text: line.map(g => g.unicode).join("").trim(),
    positions: line.filter((g, i) => g.unicode !== " " && (i === 0 || line[i - 1]!.unicode === " ")).map(g => (Math.round(g.bbox[0] * 1e9) - Math.round(line[0]!.bbox[0] * 1e9)) / 1e9)
  }));
}

// Recorded word origins from LibreOffice WASM 2.7.2, core
// d1c9e0e4e1ddeb24fe8f93e56860b3765043f8b1. Compare nonspace word
// starts: a trailing-space rectangle must not imply final-line expansion.
for (const route of ["sync", "file"] as const) for (const fixture of fixtures) it(`retains RTF PDF justification (${route}, ${fixture.name})`, async () => {
  const lines = await convert(fixture.rtf, route);
  assert.deepEqual(lines.map(line => line.text), fixture.lines.map(line => line.text));
  for (const [index, line] of lines.entries()) {
    const expected = fixture.lines[index]!.positions;
    assert.equal(line.positions.length, expected.length);
    for (const [word, x] of line.positions.entries()) {
      // The byte renderer has an independent <=1.344pt left-baseline
      // advance difference; retained baseline differences are <=0.020pt.
      assert.ok(Math.abs(x - expected[word]!) < (route === "sync" ? 1.5 : 0.2),
        `line ${index}, word ${word}: ${x} vs ${expected[word]}`);
    }
  }
});

for (const [route, reference] of [["async", "sync"], ["command", "file"]] as const) it(`preserves justified geometry through ${route}`, async () => {
  const fixture = fixtures.find(fixture => fixture.name === "consecutive")!;
  assert.deepEqual(await convert(fixture.rtf, route), await convert(fixture.rtf, reference));
});

for (const route of ["sync", "file"] as const) it(`restores scoped justification and resets long paragraphs (${route})`, async () => {
  const text = "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu ".repeat(5);
  const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\f0\fs24 `;
  const left = await convert(`${prefix}${text}}`, route);
  const justified = await convert(`${prefix}\\qj ${text}}`, route);
  assert.ok(justified[0]!.positions.at(-1)! - left[0]!.positions.at(-1)! > 10);
  assert.deepEqual(justified.at(-1), left.at(-1));
  const lines = await convert(`${prefix}\\qj ${text}\\par {\\ql ${text}\\par }${text}\\par \\ql ${text}\\par \\qj\\pard ${text}}`, route);
  assert.deepEqual(lines, [...justified, ...left, ...justified, ...left, ...left]);
  assert.deepEqual(await convert(`${prefix}\\qj Short line}`, route), await convert(`${prefix}Short line}`, route));
});

for (const mode of ["budget", "cancel", "write"] as const) it(`keeps justified PDF output atomic on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(mode);
  const input = new TextEncoder().encode(fixtures.find(fixture => fixture.name === "justified")!.rtf);
  const saved = new TextEncoder().encode("saved"), args = ["--convert-to", "pdf", "/input.rtf"];
  const scratch = new Set<unknown>();
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
    assert.equal((await runSofficeFileCli(args, {filesystem: fs, ...sinks})).exitCode, 0);
    const length = (await readFuseFile(fs, "/input.pdf")).length;
    await writeFuseFile(fs, "/input.pdf", saved);
    const filesystem = new Proxy(fs, {get(target, key) {
      if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof target.createAnonymous>>) => {
        const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); return entry;
      };
      if (key === "release") return async (...args: Parameters<typeof target.release>) => {
        scratch.delete(args[1]); return target.release(...args);
      };
      if (key === "publish") return async (parent: Parameters<NonNullable<typeof target.publish>>[0], name: Uint8Array, chunks: AsyncIterable<Uint8Array>, options: Parameters<NonNullable<typeof target.publish>>[3]) => {
        const source = (async function* () {
          for await (const bytes of chunks) {
            if (mode === "write") throw failure;
            if (mode === "cancel") controller.abort(failure);
            yield bytes;
          }
        })();
        return target.publish!(parent, name, source, options);
      };
      const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
    }});
    await assert.rejects(runSofficeFileCli(args, {
      filesystem, signal: controller.signal, limits: mode === "budget" ? {maxOutputBytes: length - 1} : {}, ...sinks
    }), error => mode === "budget" ? error instanceof RangeError : error === failure);
    assert.equal(scratch.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), saved);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally { await fs.destroy(); }
});

it("restores justification after group metadata leaves the bounded cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const input = new TextEncoder().encode(String.raw`{\rtf1\qj ${"{".repeat(260)}\ql Nested\par${"}".repeat(260)}Restored\par Inherited\par\pard Reset}`);
    const text = new RetainedRtfText(storage, signal), position = await storage.append(input);
    const snapshot = await text.retain(position, input.length, true);
    assert.equal(snapshot.count, 4);
    assert.deepEqual(await Promise.all([0, 1, 2, 3].map(index => text.alignment(snapshot, index))), [undefined, "both", "both", undefined]);
    const other = new TextEncoder().encode(String.raw`{\rtf1 Ordinary}`);
    const second = await text.retain(await storage.append(other), other.length, true);
    assert.equal(await text.alignment(second, 0), undefined);
    assert.deepEqual(new Uint8Array(await storage.read(position, input.length)), input);
  } finally { await storage.close(); await fs.destroy(); }
});
