import assert from "node:assert/strict";
import {test} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand} from "./index.js";
import {parseHtmlBlocks} from "./html.js";
import cases from "./html-list-empty-counter-cases.json" with {type: "json"};

// Recorded LibreOffice WASM 2.7.2, pinned fonts, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0. PDF and TXT agree on these
// label/content sequences, including exactly one retained terminal empty item.
for (const target of ["pdf", "txt"]) for (const sample of cases) test(`HTML empty list items: ${sample.name} (${target})`, async () => {
  const input = new TextEncoder().encode(sample.html), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.html", input);
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", "/input.html"]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
    assert.equal(result.exitCode, 0);
    const output = await readFuseFile(fs, `/output/input.${target}`);
    const lines = target === "pdf"
      ? PdfDocument.load(output).extractPages({mode: "raw"}).flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text)))
      : new TextDecoder().decode(output).split("\n");
    assert.deepEqual(lines.map(line => line.trim()).filter(Boolean), sample.lines);
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
  } finally {await fs.destroy();}
});

test("collapsed HTML items retain restarts across paragraphs and independent nested/sibling counters", () => {
  const blocks = parseHtmlBlocks('<ol start="7"><li></li><li><p>Alpha</p><p>Tail</p>' +
    '<ol start="4"><li value="12"></li><li>Child</li><li>Other</li></ol>End</li>' +
    '<li value="20"></li><li> </li><li><p></p></li><li>Beta</li><li>Gamma</li></ol>' +
    '<ol><li></li><li>Restart</li></ol>');
  assert.deepEqual(blocks.map(block => block.text), ["7. Alpha", "Tail", "12. Child", "13. Other", "End", "20. Beta", "21. Gamma", "1. Restart"]);
});

test("terminal empty HTML items retain their own nested/sibling scope and restart", () => {
  const blocks = parseHtmlBlocks('<ol start="7"><li>Alpha<ol><li>Child</li><li></li><li> </li></ol>Tail</li>' +
    '<li value="20"></li><li><p></p></li></ol><ul><li></li><li></li></ul><ol></ol><p>After</p>');
  assert.deepEqual(blocks.map(block => block.text), ["7. Alpha", "1. Child", "2. ", "Tail", "20. ", "• ", "After"]);
  assert.deepEqual(blocks.map(block => block.indent?.left ?? 0), [709 / 20, 709 / 10, 709 / 10, 709 / 20, 709 / 20, 709 / 20, 0]);
});

test("a terminal br-only HTML item is counted once without changing its hard break", () => {
  assert.deepEqual(parseHtmlBlocks("<ol><li>Alpha</li><li><br></li></ol><p>After</p>").map(block => block.text), ["1. Alpha", "2. \n", "After"]);
});

for (const target of ["pdf", "txt"]) for (const failure of ["input limit", "output limit", "cancellation"] as const) test(`HTML collapsed list counters keep ${target} output atomic on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), input = new TextEncoder().encode(cases.find(sample => sample.name === "two-trailing")!.html);
  const previous = new TextEncoder().encode("saved output"), controller = new AbortController(), reason = new Error("cancel list conversion");
  try {
    await writeFuseFile(fs, "/input.html", input);
    await mkdirFusePath(fs, "/output");
    await writeFuseFile(fs, `/output/input.${target}`, previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", target, "--outdir", "/output", "/input.html"]),
      signal: controller.signal, stdin: toByteSource(""),
      stdout: {async write() {if (failure === "cancellation") controller.abort(reason);}}, stderr: {async write() {}}}),
    error => failure === "cancellation" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, `/output/input.${target}`), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/output")).map(e => new TextDecoder().decode(e.name)), [`input.${target}`]);
  } finally {await fs.destroy();}
});
