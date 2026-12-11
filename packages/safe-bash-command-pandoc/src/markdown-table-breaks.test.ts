import {readFileSync} from "node:fs";
import {parseFragment, type DefaultTreeAdapterMap} from "parse5";
import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, writeDocument} from "./engine.js";
import {createPandocCommand} from "./command.js";
import type {Attr, Block, Cell, Inline} from "./ast-types.js";
import type {ConversionOptions} from "./types.js";

const encode = (value: string) => new TextEncoder().encode(value);
const a: Attr = ["", [], []];
const s = (c: string): Inline => ({t: "Str", c});
const br: Inline = {t: "LineBreak"};
const docx = readFileSync(new URL("./fixtures/table-cell-break.docx", import.meta.url));
async function input(content: readonly Inline[], right = "Right", header = false) {
  const cell = (c: readonly Inline[]): Cell => [a, "AlignDefault", 1, 1, [{t: "Plain", c}]];
  const row = [a, [cell(content), cell(right ? [s(right)] : [])]] as const;
  const headings = [a, [cell([s("Description")]), cell([s("Value")])]] as const;
  const table: Block = {t: "Table", c: [a, [null, []], [["AlignDefault", {t: "ColWidthDefault"}], ["AlignDefault", {t: "ColWidthDefault"}]],
    [a, [header ? row : headings]], [[a, 0, [], [header ? headings : row]]], [a, []]]};
  const result = await writeDocument({blocks: [table], metadata: {}, resources: []}, {to: "json"}, {});
  if (result.kind !== "text") throw new Error("Expected JSON");
  return encode(result.text);
}

async function render(bytes: Uint8Array, options: ConversionOptions, retained: boolean) {
  if (!retained) {
    const result = await convert([{bytes}], options, {});
    if (result.kind !== "text") throw new Error("Expected text");
    return result;
  }
  const fs = createMemoryFuseFileSystem();
  let text = "";
  try {
    const result = await convertToOutput([{bytes}], options, {workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}});
    return {...result, text};
  } finally {
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
}

// Parse the emitted Markdown, render it, then inspect actual HTML rows and cells.
async function rows(markdown: string, from: string) {
  const result = await convert([{bytes: encode(markdown)}], {from: from === "markdown" ? "markdown-smart" : from, to: "html"}, {});
  if (result.kind !== "text") throw new Error("Expected HTML");
  type Node = DefaultTreeAdapterMap["node"];
  const children = (node: Node): Node[] => "childNodes" in node ? node.childNodes : [];
  const text = (node: Node): string => "value" in node ? node.value : "tagName" in node && node.tagName === "br" ? "\n" : children(node).map(text).join("");
  const cells: string[][] = [];
  function visit(node: Node): void {
    if ("tagName" in node && node.tagName === "tr") cells.push(children(node).filter(child => "tagName" in child && ["th", "td"].includes(child.tagName)).map(text));
    else children(node).forEach(visit);
  }
  visit(parseFragment(result.text));
  return cells;
}

const cases: {name: string; content: Inline[]; expected: string; right?: string; header?: boolean}[] = [
  {name: "plain cell", content: [s("Plain")], expected: "Plain"},
  {name: "hard break", content: [s("Line one"), br, s("Line two")], expected: "Line one\nLine two"},
  {name: "literal punctuation", content: [s("a|b\\*_`[link] <br />"), br, s("c|d")], expected: "a|b\\*_`[link] <br />\nc|d"},
  {name: "adjacent empty cell", content: [s("one"), br, s("two")], expected: "one\ntwo", right: ""},
  {name: "multiple breaks", content: [br, s("one"), br, br, s("two"), br], expected: "\none\n\ntwo\n"},
  {name: "header break", content: [s("one"), br, s("two")], expected: "one\ntwo", header: true},
  {name: "soft break", content: [s("one"), {t: "SoftBreak"}, s("two")], expected: "one two"},
  {name: "formatted break", content: [{t: "Strong", c: [s("one"), br, s("two")]}], expected: "one\ntwo"},
  {name: "link break", content: [{t: "Link", c: [a, [s("one"), br, s("two")], ["/target", ""]]}], expected: "one\ntwo"},
  {name: "span break", content: [{t: "Span", c: [a, [s("one"), br, s("two")]]}], expected: "one\ntwo"},
  {name: "quoted break", content: [{t: "Quoted", c: ["DoubleQuote", [s("one"), br, s("two")]]}], expected: '"one\ntwo"'}
];

for (const retained of [false, true]) for (const to of ["gfm", "markdown"]) {
  it.each(cases)(`preserves $name after parsing ${to} (retained=${retained})`, async ({content, expected, right = "Right", header = false}) => {
    const bytes = await input(content, right, header), original = bytes.slice();
    const result = await render(bytes, {from: "json", to, failIfWarnings: true}, retained);
    expect(result.diagnostics).toEqual([]);
    expect(await rows(result.text, to)).toEqual(header ? [[expected, right], ["Description", "Value"]] : [["Description", "Value"], [expected, right]]);
    expect(bytes).toEqual(original);
  });

  it(`rejects or diagnoses disabled raw_html in ${to} (retained=${retained})`, async () => {
    const bytes = await input([s("one"), br, s("two")]), options = {from: "json", to: `${to}-raw_html`};
    await expect(render(bytes, options, retained)).rejects.toMatchObject({code: "E_UNSUPPORTED_FEATURE"});
    const result = await render(bytes, {...options, lossy: true}, retained);
    expect(result.diagnostics).toMatchObject([{code: "W_TABLE_LOSS", message: "Flattened cell line break"}]);
    expect(await rows(result.text, options.to)).toEqual([["Description", "Value"], ["one two", "Right"]]);
    await expect(render(bytes, {...options, lossy: true, failIfWarnings: true}, retained)).rejects.toMatchObject({code: "E_WARNINGS"});
  });
}

it.each([
  ["gfm", false], ["markdown", false],
  ["gfm-raw_html", false], ["markdown-raw_html", false],
  ["gfm-raw_html", true], ["markdown-raw_html", true]
] as const)("converts actual Word cell breaks through the %s command (failIfWarnings=%s)", async (to, failIfWarnings) => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", docx);
  await writeFuseFile(fs, "/result.md", encode("KEEP"));
  let stderr = "";
  const status = await createPandocCommand().execute({command: "pandoc", args: ["-f", "docx", "-t", to, ...(failIfWarnings ? ["--fail-if-warnings"] : []), "/input.docx", "-o", "/result.md"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  const output = new TextDecoder().decode(await readFuseFile(fs, "/result.md"));
  if (failIfWarnings) {
    expect(status.exitCode).not.toBe(0);
    expect(stderr).toContain("W_TABLE_LOSS");
    expect(output).toBe("KEEP");
  } else {
    expect(status.exitCode, stderr).toBe(0);
    if (to.endsWith("-raw_html")) expect(stderr).toContain("W_TABLE_LOSS: Flattened cell line break");
    else expect(stderr.trim().split("\n").every(line => line.includes("Flattened column width"))).toBe(true);
    expect(await rows(output, to)).toEqual([["Description", "Value"], [to.endsWith("-raw_html") ? "Line one Line two" : "Line one\nLine two", "Right"]]);
  }
  expect(await readFuseFile(fs, "/input.docx")).toEqual(Uint8Array.from(docx));
});

it.each(["output", "work", "retained", "cancel"])("keeps %s failures atomic and source bytes intact", async mode => {
  const bytes = await input([s("one"), ...Array.from({length: 100}, () => br), s("two")]), original = bytes.slice();
  for (const retained of [false, true]) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), write = vi.fn(async () => {});
    const limits = mode === "output" ? {outputBytes: 64} : mode === "work" ? {work: 1} : mode === "retained" ? {retainedBytes: 64} : {};
    await expect(convertToOutput([{bytes}], {from: "json", to: "gfm"}, {limits,
      ...(retained ? {workingFiles: {fs, directory: "/", cacheBytes: 16384}} : {}),
      signal: controller.signal, yield: async () => {if (mode === "cancel") controller.abort();},
      output: {write, async close() {}, async abort() {}}
    })).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_LIMIT"});
    expect(write).not.toHaveBeenCalled();
    expect(bytes).toEqual(original);
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});
