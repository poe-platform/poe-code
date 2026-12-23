import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/word-hair-space/metrics.json" with {type: "json"};

// Recorded @matbee/libreoffice-converter 2.7.2 WASM,
// wrapper b72a3d584bc28c5111afafcf25def7a24fb5fcb0. DOCX inputs were saved by WASM.
// Courier uses a blank glyph plus a positioning adjustment; measure the next origin.
const inputs = await Promise.all(reference.map(sample => readFile(new URL(`./fixtures/word-hair-space/${sample.name}`, import.meta.url)).then(bytes => new Uint8Array(bytes))));
for (const route of ["command", "sync"] as const)
for (const [index, sample] of reference.entries())
it(`preserves recorded hair-space metrics: ${sample.name} (${route})`, async () => {
  const glyphs = (await convert(inputs[index]!, sample.name, route))!;
  assert.equal(glyphs.map(g => g.unicode).join(""), "A\u200aB");
  assert.deepEqual(glyphs[1]!.outline?.segments, [], "hair space has no visible outline");
  for (const [i, glyph] of glyphs.entries()) {
    const expected = sample.glyphs[i]!;
    assert.equal(glyph.fontName.split("+").at(-1), expected.font);
    assert.equal(glyph.fontSize, expected.size);
    assert.ok(Math.abs(glyph.baselineY - expected.y) < 0.001);
    for (const [channel, value] of Object.entries({r: 0x34 / 255, g: 0x66 / 255, b: 0xa3 / 255})) assert.ok(Math.abs(glyph.color[channel as "r" | "g" | "b"] - value) < 0.00001);
  }
  // Direct ODT origin and standard/embedded letter metrics are separate from
  // the blank's advance. Assert its actual painted gap independently.
  const actual = glyphs[2]!.matrix[4] - glyphs[1]!.matrix[4];
  const expected = sample.glyphs[2]!.x - sample.glyphs[1]!.x;
  assert.ok(Math.abs(actual - expected) < 0.001, `hair-space advance ${actual}, expected ${expected}`);
});

for (const failure of ["input limit", "output limit", "cancel", "storage"] as const)
it(`preserves hair-space source, atomic output and storage bounds on ${failure}`, async t => {
  const controller = new AbortController(), write = PagedStorage.prototype.write;
  let injected = false;
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    assert.ok(bytes.length <= 16384);
    if (new TextDecoder().decode(bytes).includes("LiberationSans")) {
      injected = true;
      if (failure === "cancel") controller.abort();
      if (failure === "storage") throw new Error("font storage failed");
    }
    return write.call(this, position, bytes);
  });
  await convert(inputs[0]!, reference[0]!.name, "command", failure, controller);
  assert.equal(injected, failure !== "input limit");
});

async function convert(input: Uint8Array, name: string, route: "command" | "sync", failure?: "input limit" | "output limit" | "cancel" | "storage", controller = new AbortController()) {
  const original = input.slice(), previous = Uint8Array.of(1, 2, 3), path = `/input.${name.split(".").at(-1)}`;
  const files = new Map([[path, input], ["/input.pdf", previous]]);
  const backing = createMemoryFuseFileSystem(), scratch = new Set<unknown>();
  const fs = {...backing,
    async createAnonymous(...args: Parameters<NonNullable<typeof backing.createAnonymous>>) {const entry = await backing.createAnonymous!(...args); scratch.add(entry.fh); return entry;},
    async release(...args: Parameters<typeof backing.release>) {scratch.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 16384); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 16384); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, path, input); await writeFuseFile(backing, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", path];
    let diagnostic = "";
    const execute = async () => route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1000} : {}}).execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {diagnostic += new TextDecoder().decode(bytes);}}
    });
    if (failure && failure !== "storage") await assert.rejects(execute, failure === "cancel" ? {name: "AbortError"} : /limit/i);
    else {
      const result = await execute();
      assert.equal(result.exitCode, failure ? 1 : 0, "stderr" in result ? result.stderr : diagnostic);
      if (failure === "storage") assert.ok(diagnostic.includes("font storage failed"));
    }
    assert.equal(scratch.size, 0);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get(path), original);
    assert.deepEqual(await readFuseFile(backing, path), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [path.slice(1), "input.pdf"].sort());
    if (failure) {assert.deepEqual(await readFuseFile(backing, "/input.pdf"), previous); return;}
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(backing, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0);
    assert.equal(page.width, 612); assert.equal(page.height, 792);
    return page.evaluateDisplayList().glyphs;
  } finally {await fs.destroy();}
}
