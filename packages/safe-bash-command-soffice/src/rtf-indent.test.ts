import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedRtfText } from "./retained-rtf.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const document = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0\fswiss Arial;}}{\colortbl;\red255\green255\blue0;}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\f0\fs24 ${body}}`;
const routes = ["sync", "async", "file", "command"] as const;
async function convert(source: string, route: typeof routes[number]) {
  const input = encode(source), original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (route === "sync" || route === "async") {
    const files = new Map([["/input.rtf", input]]);
    const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let diagnostic = "";
      const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
      const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({
        command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io
      });
      assert.equal(result.exitCode, 0, diagnostic);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally { await fs.destroy(); }
  }
  const pdf = PdfDocument.load(output);
  return Array.from({length: pdf.pageCount}, (_, index) => {
    const glyphs = pdf.getPage(index).evaluateDisplayList().glyphs;
    const lines = new Map<number, (typeof glyphs)[number][]>();
    for (const glyph of glyphs) {
      if (!lines.has(glyph.baselineY)) lines.set(glyph.baselineY, []);
      lines.get(glyph.baselineY)!.push(glyph);
    }
    return [...lines.values()].map(line => ({text: line.map(g => g.unicode).join(""), x: line[0]!.matrix[4], right: line.at(-1)!.bbox[2]}));
  }).flat();
}

// Recorded LibreOffice WASM positions: 72.1/72.1, 108.1/108.1,
// 90.1/72.1, and 90.1/108.1 pt. Compare the authored offsets exactly.
// Both renderers cover every indent; adapters retain hanging and scoped controls.
for (const route of routes) for (const [name, controls, first, next] of [
  ["plain", "", 72, 72],
  ["left", String.raw`\li720`, 108, 108],
  ["first line", String.raw`\fi360`, 90, 72],
  ["hanging", String.raw`\li720\fi-360`, 90, 108],
  ["negative left", String.raw`\li-360\fi180`, 63, 54]
] as const) if (route === "sync" || route === "command" || name === "hanging") it(`preserves RTF ${name} indentation across an authored soft break (${route})`, async () => {
  const lines = await convert(document(String.raw`\pard${controls} Alpha\line Beta\par`), route);
  assert.deepEqual(lines.map(({text, x}) => ({text, x})), [{text: "Alpha", x: first + 0.1}, {text: "Beta", x: next + 0.1}]);
});

for (const route of routes) {
  it(`resets and scopes RTF paragraph indents without resetting them at soft breaks (${route})`, async () => {
    const lines = await convert(document(String.raw`\pard\li720\fi360 Alpha\line Beta\par Gamma\line Delta\par{\li1440\fi-360 Nested\line Continuation\par}Restored\line Body\par\plain Plain\line Continuation\par\pard Reset\line Body\par`), route);
    assert.deepEqual(lines.map(line => line.x), [126.1, 108.1, 126.1, 108.1, 126.1, 144.1, 126.1, 108.1, 126.1, 108.1, 72.1, 72.1]);
    assert.deepEqual(lines.map(line => line.text), ["Alpha", "Beta", "Gamma", "Delta", "Nested", "Continuation", "Restored", "Body", "Plain", "Continuation", "Reset", "Body"]);
  });

  if (route === "sync" || route === "command") it(`wraps within the indented width and uses first-line indentation once per paragraph (${route})`, async () => {
    const text = Array(50).fill("Word").join(" ");
    const lines = await convert(document(String.raw`\pard\li720\fi720 ${text}\line Beta\par Next\line Final\par`), route);
    assert.ok(lines.length > 5);
    const next = lines.findIndex(line => line.text === "Next");
    assert.equal(lines[0]!.x, 144.1);
    for (const line of lines.slice(1, next)) assert.equal(line.x, 108.1);
    assert.equal(lines[next]!.x, 144.1);
    assert.equal(lines[next + 1]!.x, 108.1);
    assert.ok(lines.every(line => line.right <= 540.01));
    assert.equal(lines.slice(0, next - 1).map(line => line.text.trimEnd()).join(" "), text);
    assert.equal(lines[next - 1]!.text, "Beta");
    assert.ok(lines[0]!.text.length < lines[1]!.text.length);
  });

  if (route === "sync" || route === "command") it(`keeps a leading soft break inside its indented paragraph (${route})`, async () => {
    const lines = await convert(document(String.raw`\pard\li720\fi360\line Alpha\par Beta`), route);
    assert.deepEqual(lines.map(({text, x}) => ({text, x})), [{text: "Alpha", x: 108.1}, {text: "Beta", x: 126.1}]);
  });
}

for (const mode of ["cancel", "output-limit"] as const) it(`preserves the indented RTF source and previous output on ${mode}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel RTF indentation");
  const input = encode(document(String.raw`\li720\fi-360\ri720 Alpha\line Beta\par`)), previous = encode("previous output");
  try {
    await writeFuseFile(fs, "/input.rtf", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: mode === "output-limit" ? {maxOutputBytes: 100} : {},
      inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    }), error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
  } finally { await fs.destroy(); }
});

it("retains soft breaks in their paragraphs through bounded backing storage", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = encode(document(String.raw`\li720\fi-360 Alpha\line Beta\par Gamma\line Delta\par\pard Reset`));
    const position = await storage.append(source);
    const text = new RetainedRtfText(storage, signal), snapshot = await text.retain(position, source.length, true);
    assert.equal(snapshot.count, 3);
    assert.deepEqual(await text.indent(snapshot, 0), {left: 36, firstLine: -18, right: 0});
    assert.deepEqual(await text.indent(snapshot, 1), {left: 36, firstLine: -18, right: 0});
    assert.deepEqual(await text.indent(snapshot, 2), {left: 0, firstLine: 0, right: 0});
    for (const [index, expected] of ["Alpha\nBeta", "Gamma\nDelta", "Reset"].entries()) {
      let value = "";
      for await (const bytes of text.streamBlock(snapshot, index)) value += new TextDecoder().decode(bytes);
      assert.equal(value, expected);
    }
    const second = encode(document("Ordinary"));
    const other = await text.retain(await storage.append(second), second.length, true);
    assert.equal(other.count, 1);
    assert.deepEqual(await text.indent(other, 0), {left: 0, firstLine: 0, right: 0});
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
  } finally { await storage.close(); await fs.destroy(); }
});

it("restores signed paragraph indents after group metadata leaves the bounded cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const source = encode(document(String.raw`\li720\fi-360\ri720 ${"{".repeat(260)}\li-360\fi180\ri-360 Nested\line Body\par${"}".repeat(260)}Restored\line Body\par`));
    const text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(await storage.append(source), source.length, true);
    assert.equal(snapshot.count, 2);
    assert.deepEqual(await text.indent(snapshot, 0), {left: -18, firstLine: 9, right: -18});
    assert.deepEqual(await text.indent(snapshot, 1), {left: 36, firstLine: -18, right: 36});
  } finally { await storage.close(); await fs.destroy(); }
});

const smallDocument = (body: string) => String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Times New Roman;}}\paperw4800\paperh6400\margl720\margr720\margt720\margb720\f0\fs24 ${body}}`;

// Positive shifts are recorded from LibreOffice WASM 2.7.2; negative values
// exercise the signed-indent contract. Compare identical text to its control
// because absolute glyph positions differ slightly between renderers.
for (const route of ["sync", "file"] as const) {
  it(`applies RTF right indents to alignment, resets and group restoration (${route})`, async () => {
    const plain = await convert(smallDocument(String.raw`\qr Before\par Target\par After`), route);
    for (const [body, shifts] of [
      [String.raw`\qr Before\par\ri720 Target\par\ri0 After`, [0, -36, 0]],
      [String.raw`\qr Before\par\ri1440 Target\par\ri0 After`, [0, -72, 0]],
      [String.raw`\qr\ri720 Before\par{\ri1440 Target\par}After`, [-36, -72, -36]],
      [String.raw`\qr\ri720 Before\par\pard\qr Target\par After`, [-36, 0, 0]],
      [String.raw`\qr\ri-360 Before\par{\ri720 Target\par}After`, [18, -36, 18]]
    ] as const) {
      const lines = await convert(smallDocument(body), route);
      assert.deepEqual(lines.map(line => line.text), plain.map(line => line.text));
      for (const [index, line] of lines.entries()) assert.ok(Math.abs(line.right - plain[index]!.right - shifts[index]!) < 0.001);
    }
    for (const [alignment, shift] of [[String.raw`\ql`, 0], [String.raw`\qc`, -18]] as const) {
      const plain = await convert(smallDocument(`${alignment} Target`), route);
      const indented = await convert(smallDocument(`${alignment}\\ri720 Target`), route);
      assert.ok(Math.abs(indented[0]!.x - plain[0]!.x - shift) < 0.001);
    }
  });

  it(`wraps RTF text inside the right indent while preserving left and hanging indents (${route})`, async () => {
    const text = "Alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu.";
    const plain = await convert(smallDocument(text), route);
    const lines = await convert(smallDocument(String.raw`\ri720 ${text}`), route);
    assert.deepEqual(lines.map(line => line.text.trimEnd()), ["Alpha beta gamma delta", "epsilon zeta eta theta iota", "kappa lambda mu."]);
    assert.ok(plain[0]!.text.includes("epsilon"));
    const hanging = await convert(smallDocument(String.raw`\li360\fi-180\ri720 ${text}\line End\par Next`), route);
    assert.equal(hanging[0]!.x, 45.1);
    for (const line of hanging.slice(1, -1)) assert.equal(line.x, 54.1);
    assert.equal(hanging.at(-1)!.x, 45.1);
    assert.ok(hanging.every(line => line.right <= 168.01));
  });
}

for (const route of ["async", "command"] as const) it(`preserves scoped RTF right indents through ${route}`, async () => {
  const lines = await convert(smallDocument(String.raw`\qr\ri720 Same\par{\ri1440 Same\par}Same\par\plain Same\line Same\par\pard\qr Same`), route);
  const plain = lines.at(-1)!.right;
  assert.deepEqual(lines.map(line => line.text), Array(6).fill("Same"));
  for (const [index, shift] of [-36, -72, -36, -36, -36, 0].entries()) assert.ok(Math.abs(lines[index]!.right - plain - shift) < 0.001);
});

for (const route of ["sync", "file"] as const) it(`rejects invalid or width-consuming RTF right indents atomically (${route})`, async () => {
  for (const [control, diagnostic] of [[String.raw`\ri`, "Invalid RTF paragraph indent"], [String.raw`\ri9007199254740992`, "Invalid RTF paragraph indent"], [String.raw`\ri3360`, "no text width"]] as const) {
    const input = encode(smallDocument(`${control} Target`)), previous = encode("previous output");
    const args = ["--convert-to", "pdf", "/input.rtf"];
    if (route === "sync") {
      const files = new Map([["/input.rtf", input], ["/input.pdf", previous]]);
      const result = runSofficeCliSync(args, files);
      assert.notEqual(result.exitCode, 0);
      assert.ok(result.stderr.includes(diagnostic));
      assert.deepEqual(files.get("/input.rtf"), input);
      assert.deepEqual(files.get("/input.pdf"), previous);
    } else {
      const fs = createMemoryFuseFileSystem();
      try {
        await writeFuseFile(fs, "/input.rtf", input);
        await writeFuseFile(fs, "/input.pdf", previous);
        let stderr = "";
        const result = await runSofficeFileCli(args, {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}});
        assert.notEqual(result.exitCode, 0);
        assert.ok(stderr.includes(diagnostic), stderr);
        assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
        assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.pdf", "input.rtf"]);
      } finally { await fs.destroy(); }
    }
  }
});
