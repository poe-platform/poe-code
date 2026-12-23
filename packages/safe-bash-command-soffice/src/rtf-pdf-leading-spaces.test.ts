import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-pdf-leading-spaces.json" with {type: "json"};

const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
async function convert(rtf: string, route: "command" | "sync" | "async" | "file") {
  const input = encode(rtf), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList().glyphs.filter(g => g.unicode.trim());
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync", "async", "file"] as const)
it(`retains recorded RTF leading-space advances (${route})`, async () => {
  const plain = recorded.cases.find(c => c.name === "plain")!;
  const control = await convert(plain.rtf, route), origin = plain.glyphs.find(g => g.c === "A")!.x;
  for (const sample of recorded.cases.filter(c => route === "command" || route === "sync" || c.name === "leading")) {
    assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
    const glyphs = await convert(sample.rtf, route), expected = sample.glyphs.filter(g => g.c.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), "AlphaBeta");
    for (const [i, glyph] of glyphs.entries()) {
      const advance = glyph.matrix[4] - control[0]!.matrix[4], reference = expected[i]!.x - origin;
      assert.ok(Math.abs(advance - reference) < 0.06, `${sample.name}: ${glyph.unicode} advance ${advance} vs ${reference}`);
      assert.equal(glyph.baselineY, control[i]!.baselineY);
    }
  }
});

// Derived controls check layout invariants without claiming new oracle recordings.
for (const route of ["command", "sync"] as const)
it(`keeps leading spaces in their styled run and off wrapped continuation lines (${route})`, async () => {
  const plain = recorded.cases.find(c => c.name === "plain")!.rtf;
  const narrow = plain.replace("Alpha Beta", "Alpha Beta Gamma Delta").replace(String.raw`\f0\fs24 `, String.raw`\paperw4400\f0\fs24 `);
  const control = await convert(narrow, route);
  const spaced = await convert(narrow.replace("Alpha", "  Alpha"), route);
  assert.ok(spaced[0]!.matrix[4] > control[0]!.matrix[4] + 5);
  assert.ok(spaced.some(g => g.baselineY !== spaced[0]!.baselineY), "text wraps");
  for (let i = 1; i < spaced.length; i++) if (spaced[i]!.baselineY !== spaced[i - 1]!.baselineY)
    assert.equal(spaced[i]!.matrix[4], control[0]!.matrix[4], "continuation returns to the paragraph origin");
  const styled = await convert(plain.replace("Alpha", String.raw`{\fs48  }Alpha`), route);
  const ordinary = await convert(plain.replace("Alpha", " Alpha"), route);
  assert.ok(Math.abs(styled[0]!.matrix[4] - control[0]!.matrix[4] - 2 * (ordinary[0]!.matrix[4] - control[0]!.matrix[4])) < 0.06,
    "doubling the leading space's font size doubles its advance");
  const following = await convert(plain.replace("Alpha Beta", String.raw`Before\par { }Alpha Beta`), route);
  assert.equal(following.find(g => g.unicode === "A")!.matrix[4], ordinary[0]!.matrix[4], "space survives paragraph and group boundaries");
});

for (const mode of ["success", "input limit", "output limit", "cancellation"] as const)
it(`keeps leading-space PDF I/O bounded and output atomic on ${mode}`, async t => {
  const input = encode(recorded.cases.find(c => c.name === "leading")!.rtf), saved = encode("previous PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error(mode), handles = new Set<unknown>();
  const styles = RetainedRtfText.prototype.styles;
  t.mock.method(RetainedRtfText.prototype, "styles", async function*(this: RetainedRtfText, ...args: Parameters<typeof styles>) {
    for await (const style of styles.call(this, ...args)) {
      if (mode === "cancellation") controller.abort(reason);
      yield style;
    }
  });
  const fs = {...backing,
    async open(...args: Parameters<typeof backing.open>) {const handle = await backing.open(...args); handles.add(handle); return handle;},
    async release(...args: Parameters<typeof backing.release>) {handles.delete(args[1]); return backing.release(...args);},
    async read(...args: Parameters<typeof backing.read>) {assert.ok(args[3] <= 65536); return backing.read(...args);},
    async write(...args: Parameters<NonNullable<typeof backing.write>>) {assert.ok(args[3].length <= 65536); return backing.write!(...args);}
  };
  try {
    await writeFuseFile(backing, "/input.rtf", input); await writeFuseFile(backing, "/input.pdf", saved);
    const operation = runSofficeFileCli(args, {filesystem: fs, signal: controller.signal, ...sinks,
      limits: mode === "input limit" ? {maxInputBytes: input.length - 1} : mode === "output limit" ? {maxOutputBytes: 1} : {}});
    if (mode === "success") assert.equal((await operation).exitCode, 0);
    else {
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError : error === reason);
      assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await backing.destroy();}
});
