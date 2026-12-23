import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";
import recorded from "./fixtures/rtf-pdf-empty-paragraphs.json" with {type: "json"};
import {RetainedRtfText} from "./retained-rtf.js";

const encode = (text: string) => new TextEncoder().encode(text);
const args = ["--headless", "--convert-to", "pdf", "/input.rtf"];
const sinks = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {assert.fail(new TextDecoder().decode(bytes));}}};
async function convert(input: Uint8Array, route: "command" | "sync" | "async" | "file") {
  const original = input.slice(), fs = createMemoryFuseFileSystem(), files = new Map([["/input.rtf", input]]);
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...sinks})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, signal: new AbortController().signal,
        ...createCommandArguments(args), stdin: toByteSource(""), ...sinks});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : undefined);
    assert.deepEqual(files.get("/input.rtf"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
    return PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync", "async", "file"] as const)
for (const sample of recorded.cases.filter(c => route === "command" || route === "sync" || c.name === "two-blanks"))
it(`reserves RTF empty paragraph height: ${sample.name} (${route})`, async () => {
  const pdf = await convert(encode(sample.rtf), route);
  assert.equal(pdf.pageCount, 1);
  const page = pdf.getPage(0), lines: {text: string; baseline: number}[] = [];
  for (const glyph of page.evaluateDisplayList().glyphs) {
    const baseline = page.height - glyph.baselineY;
    if (lines.at(-1)?.baseline !== baseline) lines.push({text: "", baseline});
    lines.at(-1)!.text += glyph.unicode;
  }
  assert.deepEqual(lines.map(line => line.text), sample.lines.map(line => line.text), "empty paragraphs paint no text");
  for (const [i, expected] of sample.lines.entries()) assert.ok(Math.abs(lines[i]!.baseline - expected.baseline) < 0.06,
    `${expected.text}: ${lines[i]!.baseline} vs recorded ${expected.baseline}`);
});

// Derived controls: replacing an empty mark with a glyph in the same font
// must reserve the same line box. These are not additional oracle recordings.
for (const route of ["command", "sync"] as const)
for (const [font, size, emphasis] of [
  ["Times New Roman", 8, ""], ["Times New Roman", 24, ""],
  ["Arial", 24, String.raw`\b\i`], ["Courier New", 16, String.raw`\i`]
] as const)
it(`uses the empty paragraph mark's font metrics: ${font} ${size} ${emphasis} (${route})`, async () => {
  const fixture = (mark: string) => encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}{\f1 ${font};}}\f0\fs24 {\f1\fs${size * 2}${emphasis} ${mark}\par}Alpha\par{\f1\fs${size * 2}${emphasis} ${mark}\par}Beta\par}`);
  const empty = await convert(fixture(""), route), filled = await convert(fixture("X"), route);
  assert.equal(empty.pageCount, filled.pageCount);
  const actual = empty.getPage(0).evaluateDisplayList().glyphs, control = filled.getPage(0).evaluateDisplayList().glyphs;
  assert.equal(actual.map(g => g.unicode).join(""), "AlphaBeta");
  for (const letter of ["A", "B"]) assert.equal(actual.find(g => g.unicode === letter)!.baselineY, control.find(g => g.unicode === letter)!.baselineY);
});

for (const route of ["command", "sync"] as const)
it(`reserves trailing empty paragraphs across page boundaries (${route})`, async () => {
  const fixture = (mark: string, count: number) => encode(String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\paperh1800\margt200\margb200\f0\fs24 Alpha\par ${(mark + String.raw`\par `).repeat(count)}}`);
  const one = await convert(fixture("", 0), route), empty = await convert(fixture("", 5), route), filled = await convert(fixture("X", 5), route);
  assert.equal(one.pageCount, 1);
  assert.equal(empty.pageCount, 2);
  assert.equal(empty.pageCount, filled.pageCount);
  assert.equal(empty.getPage(0).evaluateDisplayList().glyphs.map(g => g.unicode).join(""), "Alpha");
  assert.equal(empty.getPage(1).evaluateDisplayList().glyphs.length, 0);
});

for (const mode of ["success", "input limit", "output limit", "cancellation"] as const)
it(`keeps empty paragraph I/O bounded and output atomic on ${mode}`, async t => {
  const input = encode(recorded.cases.find(c => c.name === "two-blanks")!.rtf), saved = encode("previous PDF");
  const backing = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel empty paragraph layout"), handles = new Set<unknown>();
  let reached = false;
  const styles = RetainedRtfText.prototype.styles;
  t.mock.method(RetainedRtfText.prototype, "styles", async function*(this: RetainedRtfText, ...args: Parameters<typeof styles>) {
    for await (const style of styles.call(this, ...args)) {
      if (!style.length) {reached = true; if (mode === "cancellation") controller.abort(reason);}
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
      await assert.rejects(operation, error => mode === "cancellation" ? error === reason : error instanceof RangeError);
      assert.deepEqual(await readFuseFile(backing, "/input.pdf"), saved);
    }
    if (mode !== "input limit") assert.ok(reached, "laid out the retained empty mark");
    assert.equal(handles.size, 0);
    assert.deepEqual(await readFuseFile(backing, "/input.rtf"), input);
    assert.deepEqual((await readFuseDirectory(backing, "/")).map(e => new TextDecoder().decode(e.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally {await backing.destroy();}
});
