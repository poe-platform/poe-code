import {expect, it, vi} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs/core";
import {convert, convertToOutput, readDocument, writeDocument} from "./index.js";
import {createStandalonePandocCommand} from "./safe-bash.js";
import type {Block} from "./ast-types.js";

const bytes = (text: string) => new TextEncoder().encode(text);
const blocks = (text: string): Block[] => [{t: "Para", c: [{t: "Code", c: [["", [], []], text]}]}];

it.each(["plain", "code_value", "a b", "  a  b  ", "{}#$%&_~^\\", "café東京😀", "[x]\\input{secret}"])("round trips Code %j through both LaTeX writers", async text => {
  const document = {blocks: blocks(text), metadata: {}, resources: []};
  const materialized = await writeDocument(document, {to: "latex"}, {});
  const json = await writeDocument(document, {to: "json"}, {});
  if (materialized.kind !== "text" || json.kind !== "text") throw new Error("Expected text");
  let retained = "";
  await convertToOutput([{bytes: bytes(json.text)}], {from: "json", to: "latex"}, {
    workingFiles: {fs: createMemoryFuseFileSystem(), directory: "/", cacheBytes: 16384},
    output: {async write(chunk) {retained += new TextDecoder().decode(chunk);}, async close() {}, async abort() {}}
  });
  expect(retained).toBe(materialized.text);
  for (const source of [materialized.text, retained]) {
    expect((await readDocument({bytes: bytes(source)}, {from: "latex"}, {})).blocks).toEqual(document.blocks);
  }
});

it.each([
  [String.raw`code\_value`, "code_value"],
  [String.raw`\ a\ \ b\ `, " a  b "],
  [String.raw`\{x\}\#\$\%\&\_`, "{x}#$%&_"],
  [String.raw`\textbackslash{}\textasciitilde{}\textasciicircum{}`, "\\~^"],
  [String.raw`\char"1F600{}\char"e9{}\char"5C{}unknown`, "😀é\\unknown"],
  ["a{b}[c]%comment\nd", "ab[c]d"]
])("decodes literal texttt syntax %s", async (content, expected) => {
  expect((await readDocument({bytes: bytes(`\\texttt{${content}}`)}, {from: "latex"}, {})).blocks).toEqual(blocks(expected));
});

it.each([String.raw`\char`, String.raw`\char"`, String.raw`\char"GG{}`, String.raw`\char"5G{}`, String.raw`\char"110000{}`, String.raw`\char"D800{}`, String.raw`\char"00{}`, String.raw`\char"7F{}`])("rejects malformed literal character %s", async content => {
  await expect(readDocument({bytes: bytes(`\\texttt{${content}}`)}, {from: "latex"}, {})).rejects.toMatchObject({code: "E_PARSE"});
});

it.each([String.raw`\unknown{arg}`, String.raw`\input{secret}`, String.raw`\include{secret}`, String.raw`\newcommand{\x}{value}\x`, "$x$"])("applies explicit raw policy to unsupported texttt content %s without expansion", async content => {
  const source = `\\texttt{${content}}`;
  const resolve = vi.fn(async () => bytes("secret"));
  await expect(convert([{bytes: bytes(source)}], {from: "latex", to: "json"}, {resources: {resolve}})).rejects.toMatchObject({code: "E_CAPABILITY"});
  for (const policy of [{rawContent: "retain" as const}, {rawContent: "escape" as const}, {lossy: true}]) {
    const result = await convert([{bytes: bytes(source)}], {from: "latex", to: "json", ...policy}, {resources: {resolve}});
    expect(result.diagnostics).toEqual([expect.objectContaining({code: "W_RAW_CONTENT"})]);
    if (result.kind !== "text") throw new Error("Expected JSON");
    expect(JSON.parse(result.text).blocks).toEqual([{t: "Para", c: [{t: "RawInline", c: ["latex", source]}]}]);
  }
  expect(resolve).not.toHaveBeenCalled();
});

it("keeps forbidden primitives and macro overrides unavailable", async () => {
  for (const source of [String.raw`\texttt{\write18{bad}}`, String.raw`\texttt{\directlua{bad}}`, String.raw`\newcommand{\char}{bad}\texttt{\char"5F{}}`]) {
    await expect(convert([{bytes: bytes(source)}], {from: "latex", to: "json", lossy: true}, {})).rejects.toMatchObject({code: "E_CAPABILITY"});
  }
  await expect(readDocument({bytes: bytes(String.raw`\newcommand{\x}{value}\texttt{\x}`)}, {from: "latex"}, {})).rejects.toMatchObject({code: "E_CAPABILITY"});
});

it("preserves decoding budgets and cancellation", async () => {
  const source = {bytes: bytes(String.raw`\texttt{a\char"5F{}b}`)};
  for (const limits of [{depth: 1}, {text: 2}, {work: 4}, {retainedBytes: 16}]) {
    await expect(readDocument(source, {from: "latex"}, {limits})).rejects.toMatchObject({code: "E_LIMIT"});
  }
  const controller = new AbortController();
  await expect(readDocument({bytes: bytes(`\\texttt{${String.raw`\char"5F{}`.repeat(128)}}`)}, {from: "latex"}, {
    signal: controller.signal, yield: async () => {controller.abort();}
  })).rejects.toMatchObject({code: "E_CANCELLED"});
});

it("round trips Markdown code through the public SDK and shell adapter", async () => {
  const latex = await convert([{bytes: bytes("`code_value a b` ")}], {from: "commonmark", to: "latex"}, {});
  if (latex.kind !== "text") throw new Error("Expected LaTeX");
  expect(await convert([{bytes: bytes(latex.text)}], {from: "latex", to: "plain"}, {})).toMatchObject({text: "code_value a b\n", diagnostics: []});
  let stdout = "", stderr = "";
  expect(await createStandalonePandocCommand().execute({args: ["-f=latex", "-t=json"], stdin: [bytes(latex.text)],
    stdout: {async write(chunk) {stdout += new TextDecoder().decode(chunk);}},
    stderr: {async write(chunk) {stderr += new TextDecoder().decode(chunk);}}, signal: new AbortController().signal
  })).toEqual({exitCode: 0});
  expect(stderr).toBe("");
  expect(JSON.parse(stdout).blocks).toEqual(blocks("code_value a b"));
});
