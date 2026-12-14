import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { RetainedRtfText } from "./retained-rtf.js";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const prefix = String.raw`{\rtf1\ansi\deff0{\fonttbl{\f0 Arial;}{\f1 Times New Roman;}{\f2 Courier New;}}\paperw12240\paperh15840\margl1440\margr1440\margt1440\margb1440\headery720\footery720 `;
async function convert(body: string, control = "", sync = false) {
  const input = new TextEncoder().encode(prefix + control + body + "}");
  const original = input.slice();
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/input.rtf"];
  let output: Uint8Array;
  if (sync) {
    const files = new Map([["/input.rtf", input]]);
    const result = runSofficeCliSync(args, files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(files.get("/input.rtf"), original);
    output = files.get("/output/input.pdf")!;
  } else {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.rtf", input);
      let stderr = "";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: {async write() {}}, stderr: {async write(bytes) { stderr += new TextDecoder().decode(bytes); }}});
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.rtf"), original);
      output = await readFuseFile(fs, "/output/input.pdf");
    } finally { await fs.destroy(); }
  }
  return PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
}

// LibreOffice WASM 24.8.8.0.0, converter 2.7.2, AA + three spaces + BB,
// 24pt: second A to first B. Story pair kerning is deliberately tested separately.
const references = [[0, 47.880, 34.632], [1, 47.280, 34.008], [2, 57.600, 57.600]] as const;
for (const kind of ["body", "header", "footer"] as const) for (const [font, legacy, modern] of references) {
  for (const control of ["", String.raw`\dntblnsbdb `]) it(`matches ${kind} repeated-space compatibility for font ${font}, ${control || "legacy"}`, async () => {
    const contents = String.raw`\pard\f${font}\fs48 AA   BB\par`;
    const glyphs = (await convert(kind === "body" ? contents : `{\\${kind}${contents}}Body`, control))
      .filter(g => g.unicode === "A" || g.unicode === "B");
    const expected = control ? modern : legacy;
    assert.ok(Math.abs(glyphs[2]!.matrix[4] - glyphs[1]!.matrix[4] - expected) < 0.2,
      `${glyphs[2]!.matrix[4] - glyphs[1]!.matrix[4]} vs ${expected}`);
  });
}
for (const [control, legacy] of [[String.raw`{\*\generator Microsoft Word 16.0;}`, true],
  [String.raw`{\*\generator LibreOffice;}`, false], [String.raw`\stshfdbch0 `, false],
  [String.raw`\stshfdbch31505 `, true]] as const) it(`honors compatibility metadata ${control}`, async () => {
  const glyphs = await convert(String.raw`\f0\fs48 AA   BB`, control);
  assert.equal(glyphs.map(g => g.unicode).join(""), "AA   BB");
  assert.ok(Math.abs(glyphs[5]!.matrix[4] - glyphs[1]!.matrix[4] - (legacy ? 47.880 : 34.632)) < 0.2);
});
// Recorded native last-H origin deltas for the exact legacy/modern inputs.
for (const sync of [false, true])
for (const [count, delta] of [[1, 0], [2, 7.968], [3, 11.952], [4, 15.936]] as const) it(`expands only repeated spaces (${count}) and retains the text (${sync ? "sync" : "command"})`, async () => {
  const body = String.raw`\f0\fs48 HH${" ".repeat(count)}HH`;
  const legacy = await convert(body, "", sync), modern = await convert(body, String.raw`\dntblnsbdb `, sync);
  assert.equal(legacy.map(g => g.unicode).join(""), `HH${" ".repeat(count)}HH`);
  assert.ok(Math.abs(legacy.at(-1)!.matrix[4] - modern.at(-1)!.matrix[4] - delta) < 0.05);
});

for (const kind of ["body", "header", "footer"] as const) for (const sync of [false, true]) {
  const story = (contents: string) => kind === "body" ? contents : `{\\${kind}${contents}\\par}Body`;
  it(`restores scoped fonts and sizes in repeated ${kind} spaces (${sync ? "sync" : "command"})`, async () => {
    const contents = String.raw`\f0\fs48 HH  HH{\f2 HH   HH}{\f1\fs24 HH    HH}HH  HH`;
    const legacy = await convert(story(contents), "", sync);
    const modern = await convert(story(contents), String.raw`\dntblnsbdb `, sync);
    assert.equal(legacy.map(g => g.unicode).join(""), modern.map(g => g.unicode).join(""));
    const deltas = legacy.flatMap((g, i) => g.unicode === "H" ? [g.matrix[4] - modern[i]!.matrix[4]] : []);
    const expected = [0, 0, 8, 8, 8, 8, 8, 8, 8, 8, 16, 16, 16, 16, 24, 24];
    deltas.forEach((delta, i) => assert.ok(Math.abs(delta - expected[i]!) < 0.05, `${i}: ${delta}`));
  });
  it(`measures expanded ${kind} spaces when wrapping (${sync ? "sync" : "command"})`, async () => {
    // 90pt content width: modern HH   HH fits; legacy must wrap.
    const contents = String.raw`\paperw4680\f0\fs48 ` + story(String.raw`\f0\fs48 HH   HH`);
    const legacy = (await convert(contents, "", sync)).filter(g => g.unicode === "H");
    const modern = (await convert(contents, String.raw`\dntblnsbdb `, sync)).filter(g => g.unicode === "H");
    assert.equal(new Set(modern.map(g => g.baselineY)).size, 1);
    assert.equal(new Set(legacy.map(g => g.baselineY)).size, 2);
  });
}

for (const failure of ["output limit", "cancellation"] as const) it(`preserves source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = new TextEncoder().encode(prefix + String.raw`\f0\fs48 AA   BB}`);
  const previous = new TextEncoder().encode("existing output");
  try {
    await writeFuseFile(fs, "/input.rtf", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.rtf"], {
      filesystem: fs, signal: controller.signal, limits: failure === "output limit" ? {maxOutputBytes: 10} : {},
      inputBudget: {check() { if (failure === "cancellation") setTimeout(() => controller.abort(), 0); }},
      stdout: {async write() {}}, stderr: {async write() {}}
    });
    if (failure === "cancellation") await assert.rejects(operation, {name: "AbortError"});
    else await assert.rejects(operation, /Output byte limit exceeded/);
    assert.deepEqual(await readFuseFile(fs, "/input.rtf"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  } finally { await fs.destroy(); }
});

it("retains repeated spaces across source pages with a one-page storage cache", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  try {
    const head = prefix + String.raw`\f0\fs48 `;
    const content = "H".repeat(4095 - head.length) + "    HH";
    const source = new TextEncoder().encode(head + content + "}");
    const position = await storage.append(source), text = new RetainedRtfText(storage, signal);
    const snapshot = await text.retain(position, source.length, true);
    const expanded = [];
    for await (const style of text.styles(snapshot, 0)) if (style.spaceExpansion) expanded.push([style.length, style.spaceExpansion]);
    assert.deepEqual(expanded, [[4, 4]]);
    let retained = "";
    for await (const bytes of text.stream(snapshot)) retained += new TextDecoder().decode(bytes);
    assert.equal(retained, content);
    assert.deepEqual(new Uint8Array(await storage.read(position, source.length)), source);
  } finally { await storage.close(); await fs.destroy(); }
});
