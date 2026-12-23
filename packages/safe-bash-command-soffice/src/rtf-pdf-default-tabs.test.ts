import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import {RetainedRtfText} from "./retained-rtf.js";
import recorded from "./fixtures/rtf-pdf-default-tabs.json" with {type: "json"};

const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
async function convert(rtf: string, route: "command" | "sync" | "async" | "file") {
  const input = new TextEncoder().encode(rtf), original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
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
it(`lays out recorded RTF default tabs (${route})`, async () => {
  const plain = recorded.cases.find(c => c.name === "plain")!;
  const control = await convert(plain.rtf, route), origin = plain.glyphs[0]!.x;
  for (const sample of recorded.cases.filter(c => route === "command" || route === "sync" || c.name === "tabs-leading-two")) {
    assert.equal(createHash("sha256").update(sample.rtf).digest("hex"), sample.inputSHA256);
    const glyphs = await convert(sample.rtf, route), expected = sample.glyphs.filter(g => g.c.trim());
    assert.equal(glyphs.map(g => g.unicode).join(""), expected.map(g => g.c).join(""), sample.name);
    for (const [i, glyph] of glyphs.entries()) {
      const advance = glyph.matrix[4] - control[0]!.matrix[4], reference = expected[i]!.x - origin;
      assert.ok(Math.abs(advance - reference) < 0.06, `${sample.name}: ${glyph.unicode} advance ${advance} vs ${reference}`);
      assert.ok(Math.abs(792 - glyph.baselineY - expected[i]!.y) < 0.06, `${sample.name}: baseline`);
    }
  }
});

// Derived controls exercise state boundaries without claiming new reference recordings.
for (const route of ["command", "sync"] as const)
it(`keeps the default tab grid across styles, groups, paragraphs and line breaks (${route})`, async () => {
  const plain = recorded.cases.find(c => c.name === "plain")!.rtf;
  const control = await convert(plain, route), origin = control[0]!.matrix[4];
  const sample = plain.replace("Alpha Beta", String.raw`\deftab1080\tx1440 {\pard\tx1800 A\tab B\tab C\par}D\tab E\tab F\par\pard G\tab H\line\tab I\par ?`);
  const glyphs = await convert(sample, route);
  assert.equal(glyphs.map(g => g.unicode).join(""), "ABCDEFGHI?");
  for (const [index, advance] of [0, 90, 108, 0, 72, 108, 0, 54, 54, 0].entries())
    assert.ok(Math.abs(glyphs[index]!.matrix[4] - origin - advance) < 0.06, `glyph ${index} advances ${advance}`);
  const styled = await convert(plain.replace("Alpha Beta", String.raw`{\fs48 A}\tab B\tab {\b C}`), route);
  assert.deepEqual(styled.map(g => Math.round(g.matrix[4] - origin)), [0, 36, 72]);
  const decoded = await convert(plain.replace("Alpha Beta", String.raw`\u65?\tab {\field{\*\fldinst HYPERLINK "https://example.test"}{\fldrslt Beta}}`), route);
  assert.equal(decoded.map(g => g.unicode).join(""), "ABeta");
  assert.ok(Math.abs(decoded[1]!.matrix[4] - origin - 36) < 0.06);
});

for (const mode of ["success", "input limit", "output limit", "cancellation", "tab limit"] as const)
it(`keeps tabbed PDF I/O bounded and output atomic on ${mode}`, async t => {
  const sample = recorded.cases.find(c => c.name === "default-mixed")!.rtf;
  const declarations = Array.from({length: 65}, (_, index) => `\\tx${(65 - index) * 20}`).join("");
  const input = new TextEncoder().encode(mode === "tab limit" ? sample.replace(String.raw`\tx1440`, declarations) : sample);
  const saved = new TextEncoder().encode("previous PDF"), backing = createMemoryFuseFileSystem();
  const controller = new AbortController(), reason = new Error(mode), handles = new Set<unknown>();
  const tabStops = RetainedRtfText.prototype.tabStops;
  t.mock.method(RetainedRtfText.prototype, "tabStops", async function(this: RetainedRtfText, ...args: Parameters<typeof tabStops>) {
    const stops = await tabStops.call(this, ...args);
    if (mode === "cancellation") controller.abort(reason);
    return stops;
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
      await assert.rejects(operation, error => mode.endsWith("limit") ? error instanceof RangeError || error instanceof Error && error.message.includes("more than 64 stops") : error === reason);
      assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    }
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
    if (mode === "tab limit") {
      const result = runSofficeCliSync(args, new Map([["/input.rtf", input]]));
      assert.equal(result.exitCode, 1); assert.ok(result.stderr.includes("more than 64 stops"));
    }
  } finally {await backing.destroy();}
});
