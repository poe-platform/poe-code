import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";
import recorded from "./fixtures/odt-justified-advances/wasm.json" with { type: "json" };

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 WASM output. Compare
// every painted origin, including unchanged left controls and final lines.
for (const expected of recorded) it(`matches recorded ODT ${expected.name} word advances`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/odt-justified-advances/${expected.name}.odt`, import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.odt", input);
    let diagnostic = "";
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, diagnostic);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
    const baselines = [...new Set(glyphs.map(g => g.baselineY))];
    assert.equal(baselines.length, expected.lines.length);
    for (const [index, line] of expected.lines.entries()) {
      const actual = glyphs.filter(g => g.baselineY === baselines[index]);
      // The recorded 18pt final blank is visually empty and outside this comparison.
      if (expected.name === "Arial-justify-18-300" && index === expected.lines.length - 1)
        while (actual.at(-1)?.unicode === " ") actual.pop();
      assert.equal(actual.map(g => g.unicode).join(""), line.text);
      for (const [i, glyph] of actual.entries()) {
        assert.equal(glyph.fontName, expected.font);
        assert.equal(glyph.fontSize, expected.size);
        assert.ok(Math.abs(glyph.baselineY - (792 - line.y)) < 0.001);
        assert.ok(Math.abs(glyph.matrix[4] - line.x[i]!) < 0.001,
          `line ${index + 1} glyph ${i} (${glyph.unicode}): ${glyph.matrix[4]} != ${line.x[i]}`);
      }
    }
    assert.deepEqual(await readFuseFile(fs, "/input.odt"), input);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await fs.destroy();}
});

for (const failure of ["output limit", "cancel"] as const)
it(`justified ODT preserves source and prior output on ${failure}`, async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/odt-justified-advances/Arial-justify-12-0.odt", import.meta.url)));
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel justified PDF");
  const previous = new TextEncoder().encode("previous PDF"), handles = new Set<unknown>();
  let reads = 0;
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {
      const entry = await backing.createAnonymous!(...args); handles.add(entry.fh); return entry;
    },
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); reads++; return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);},
    async publish(parent: Parameters<NonNullable<typeof backing.publish>>[0], name: Parameters<NonNullable<typeof backing.publish>>[1], chunks: Parameters<NonNullable<typeof backing.publish>>[2], options: Parameters<NonNullable<typeof backing.publish>>[3]) {
      return backing.publish!(parent, name, (async function* () {
        for await (const bytes of chunks) {
          assert.ok(bytes.length <= 16384);
          if (failure === "cancel") controller.abort(reason);
          yield bytes;
        }
      })(), options);
    }
  };
  try {
    await writeFuseFile(backing, "/input.odt", input); await writeFuseFile(backing, "/input.pdf", previous);
    const command = createSofficeCommand(failure === "output limit" ? {limits: {maxOutputBytes: 100}} : {});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.odt"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof RangeError);
    assert.ok(reads > 0); assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.odt"), input);
    assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.odt", "input.pdf"]);
  } finally {await backing.destroy();}
});
