import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCli, runSofficeCliSync } from "./index.js";
import { parseHtmlBlocks } from "./html.js";

const cases = [
  ...[1, 2, 3, 4, 5, 6].flatMap(level => [
    { name: `h${level} default black`, html: `<h${level}>Heading</h${level}>`,
      runs: [["Heading", [0, 0, 0]]] as const },
    { name: `h${level} explicit black`, html: `<h${level} style="color:black">Heading</h${level}>`,
      runs: [["Heading", [0, 0, 0]]] as const },
    { name: `h${level} inherited color and inline override`,
      html: `<body style="color:green"><h${level}>Green<span style="color:red">Red</span>Restored</h${level}></body>`,
      runs: [["Green", [0, 128, 0]], ["Red", [255, 0, 0]], ["Restored", [0, 128, 0]]] as const }
  ]),
  ...([
    ["", [0, 0, 128]],
    ['style="text-decoration:underline"', [0, 0, 128]],
    ['style="color:red"', [255, 0, 0]],
    ['style="color:black;text-decoration:none"', [0, 0, 0]],
    ['class="red"', [255, 0, 0]]
  ] as const).map(([attributes, color]) => ({
    name: `hyperlink color ${attributes || "default"}`,
    html: `<style>.red {color:red}</style><p>Before <a href="https://example.com/retained?q=1#target" ${attributes}>Tar<span>get</span><span style="color:red">Red</span>Restored</a> Between <a href="https://example.com/second">Second</a> After</p>`,
    runs: [["Before", [0, 0, 0]], ["Target", color],
      ["Red", [255, 0, 0]], ["Restored", color],
      ["Between", [0, 0, 0]], ["Second", [0, 0, 128]], ["After", [0, 0, 0]]] as const
  })),
  {
    name: "reported red paragraph",
    html: '<!DOCTYPE html><html><body><p style="color:#ff0000">Color marker</p></body></html>',
    runs: [["Color marker", [255, 0, 0]]]
  },
  {
    name: "inherited colors, nested overrides and invalid controls",
    html: '<p>Before <span style="color:#ff0000">Red <span style="color:#0000ff">Blue</span> RedAgain <span style="color:broken">Inherited</span></span> After</p>' +
      '<p style="color:invalid">Default</p><p style="color:#00ff00">Green</p><p>Reset</p>' +
      '<h1>Heading <span style="color:#ff0000">RedHeading</span> HeadingReset</h1>',
    runs: [["Before", [0, 0, 0]], ["Red", [255, 0, 0]], ["Blue", [0, 0, 255]],
      ["RedAgain Inherited", [255, 0, 0]], ["After Default", [0, 0, 0]], ["Green", [0, 255, 0]],
      ["Reset", [0, 0, 0]], ["Heading", [0, 0, 0]], ["RedHeading", [255, 0, 0]], ["HeadingReset", [0, 0, 0]]]
  }
] as const;

for (const mode of ["command", "async", "sync"] as const) for (const fixture of cases) {
  test(`HTML PDF paints ${fixture.name} (${mode})`, async () => {
    const input = new TextEncoder().encode(fixture.html);
    const files = new Map([["/html-color.html", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/html-color.html", input);
    const args = ["--headless", "--convert-to", "pdf", "--outdir", "/output", "/html-color.html"];
    let stderr = "";
    const result = mode === "sync" ? runSofficeCliSync(args, files) : mode === "async" ? await runSofficeCli(args, files)
      : await createSofficeCommand().execute({ command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } } });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(mode === "command" ? await readFuseFile(fs, "/html-color.html") : files.get("/html-color.html"), input);
    const pdf = PdfDocument.load(mode === "command" ? await readFuseFile(fs, "/output/html-color.pdf") : files.get("/output/html-color.pdf")!);
    const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs.filter(glyph => glyph.unicode.trim());
    assert.deepEqual(glyphs.map(glyph => [glyph.unicode, [glyph.color.r, glyph.color.g, glyph.color.b].map(channel => Math.round(channel * 255))]),
      fixture.runs.flatMap(([text, color]) => Array.from(text).filter(char => char.trim()).map(char => [char, color])));
  });
}

test("HTML color ranges follow normalized whitespace, breaks, entities and list prefixes", () => {
  const blocks = parseHtmlBlocks('<ol><li>  Plain  <span style="color:#f00">  R&amp;D <br> Red  </span> End </li></ol><pre style="color:#00f">  Blue\n </pre>');
  assert.deepEqual(blocks.map(block => block.text), ["1. Plain R&D\nRed End", "  Blue", " "]);
  assert.deepEqual(blocks.map(block => block.styles?.map(style => [block.text!.slice(style.start, style.end), style.color])),
    [[["1. ", undefined], ["Plain ", undefined], ["R&D\nRed ", "ff0000"], ["End", undefined]], [["  Blue", "0000ff"]], [[" ", "0000ff"]]]);
});

test("inline color declarations honor CSS parsing, validity and importance", () => {
  for (const style of [
    "color:#123; color:#ff0000",
    "COLOR: /* comment */ #ff0000 !important; color:#0000ff",
    "color:#ff0000; color:#xyz",
    "color:#ff0000; color:#12345",
    "color:#ff0000; color:#0000ff extra",
    "background-image:url('color:#0000ff;'); color:#ff0000",
    "color:#0000ff !important; color:#ff0000 !important"
  ]) {
    const [block] = parseHtmlBlocks(`<p style="${style}">Red</p>`);
    assert.equal(block?.styles?.[0]?.color, "ff0000", style);
  }
});

for (const failure of ["input limit", "output limit", "cancel"] as const) {
  test(`colored HTML preserves source and previous output on ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const input = new TextEncoder().encode(cases[0].html), previous = new TextEncoder().encode("previous PDF");
    await writeFuseFile(fs, "/input.html", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const reason = new Error("cancel HTML PDF");
    const command = createSofficeCommand({ limits: failure === "input limit" ? { maxInputBytes: 1 } : failure === "output limit" ? { maxOutputBytes: 1 } : {} });
    await assert.rejects(async () => command.execute({ command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--convert-to", "pdf", "/input.html"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: { async write() { if (failure === "cancel") controller.abort(reason); } }, stderr: { async write() {} } }),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.html"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  });
}
