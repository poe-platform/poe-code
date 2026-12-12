import {describe, expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput, writeDocument} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import type {Block, Inline, Attr} from "./ast-types.js";
import type {ConversionOptions} from "./types.js";
const attr: Attr = ["", [], []];
const str = (c: string): Inline => ({t: "Str", c});
const para = (...c: Inline[]): Block => ({t: "Para", c});
const row = (text: string): [Attr, [Attr, "AlignDefault", number, number, Block[]][]] => [attr, [[attr, "AlignDefault", 1, 1, [para(str(text)), para(str("tail"))]]]];
const cell = (...blocks: Block[]): [Attr, "AlignDefault", number, number, Block[]] => [attr, "AlignDefault", 1, 1, blocks];
const table = (cells: ReturnType<typeof cell>[]): Block => ({t: "Table", c: [attr, [null, []], cells.map(() => ["AlignDefault", {t: "ColWidthDefault"}]), [attr, [[attr, cells]]], [[attr, 0, [], []]], [attr, []]]});
const fixtures: Block[][] = [
  [table([cell(para({t: "Code", c: [attr, "a|b\r\nc"]}))])],
  [table([cell(para(str("a\nb")))])],
  [table([cell(para(str("long line\nboundary")))])],
  [table([cell(), cell(para())])],
  [table([cell({t: "Figure", c: [attr, [null, [para(str("caption"))]], [{t: "DefinitionList", c: [[[str("term")], [[para(str("value"))], []]]]}]]})])],
  [para({t: "Link", c: [attr, [str("one")], ["https://example.test", "title"]]}, {t: "Space"}, {t: "Link", c: [attr, [str("two")], ["https://example.test", "title"]]})],
  [], [para(str("one two")), {t: "Plain", c: []}, para(str("last"))],
  [para({t: "Quoted", c: ["DoubleQuote", [{t: "Emph", c: [str("quoted")]}]]}, {t: "Image", c: [attr, [], ["pic", "title"]]}, {t: "Note", c: [para(str("note"))]})],
  [{t: "BulletList", c: [[{t: "Plain", c: [str("outer")]}, {t: "OrderedList", c: [[3, "Decimal", "Period"], [[para(str("inner"))], []]]}], []]}],
  [{t: "CodeBlock", c: [attr, "\n a\n\tb \n"]}, {t: "BlockQuote", c: [para(str("quoted")), {t: "Div", c: [attr, [para(str("div"))]]}]}],
  [{t: "LineBlock", c: [[str("one")], [], [str("three")]]}, {t: "DefinitionList", c: [[[str("term")], [[para(str("first")), para(str("second"))], []]]]}],
  [{t: "Figure", c: [attr, [[str("short")], [para(str("long"))]], [para(str("body"))]]}],
  [{t: "Table", c: [attr, [[str("short")], [para(str("long"))]], [["AlignDefault", {t: "ColWidthDefault"}]], [attr, [row("head")]], [[attr, 0, [row("body-head")], [row("body")]]], [attr, [row("foot")]]]}],
  [{t: "Table", c: [attr, [null, []], [], [attr, [[attr, []]]], [[attr, 0, [], [[attr, []]]]], [attr, [[attr, []]]]]}],
  [para({t: "RawInline", c: ["html", ""]}), {t: "RawBlock", c: ["latex", "raw\n"]}]
];
describe.each(["gfm", "markdown"])("%s", to => {
// The alias uses the same writer; keep its pipe-containing table as a full budget control.
it.each(fixtures.map((blocks, index) => ({blocks, index})).filter(({index}) => to === "gfm" || index === 0))("retains GFM reference thresholds for fixture $index", async ({blocks}) => {
  const wire = await writeDocument({blocks, metadata: {}, resources: []}, {to: "json"}, {});
  if (wire.kind !== "text") throw new Error("Expected JSON");
  for (const options of [{}, {wrap: "auto", columns: 8}, {wrap: "preserve", eol: "crlf"}] as Partial<ConversionOptions>[]) {
    const conversion = {from: "json", to, lossy: true, ...options} as ConversionOptions;
    const input = {bytes: new TextEncoder().encode(wire.text), source: "/input.json"};
    for (let references = 0; ; references++) {
      expect(references).toBeLessThan(4096);
      const limits = {references};
      const expected = await convert([input], conversion, {limits}).catch(error => error);
      const fs = createMemoryFuseFileSystem(); let text = "";
      const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
      try {
        const actual = await convertToOutput([input], conversion, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
          async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
        }}).catch(error => error);
        expect(acquire.mock.calls.length, JSON.stringify({references, options})).toBe(0);
        if (expected instanceof Error) {
          expect(actual, JSON.stringify({references, options})).toMatchObject({code: (expected as Error & {code: string}).code, message: expected.message, location: (expected as Error & {location?: string}).location});
          expect(text).toBe("");
        } else {expect(actual, JSON.stringify({references, options})).not.toBeInstanceOf(Error); expect(text).toBe(expected.text);}
      } finally {acquire.mockRestore();}
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
      if (!(expected instanceof Error) || !expected.message.startsWith("references:")) break;
    }
  }
});

// Recorded buffered outcomes at both sides of reference, output and location transitions.
it.each(([
  [ 'json', 0, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'json', 2, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: undefined } ],
  [ 'json', 3, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 4 exceeds 3', location: '/input:1:1' } ],
  [ 'json', 25, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 26 exceeds 25', location: '/input:1:1' } ],
  [ 'json', 26, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 27 exceeds 26', location: undefined } ],
  [ 'json', 30, [ undefined, 0, 5, 20 ], [ 'lf' ], { message: 'references: 31 exceeds 30', location: undefined } ],
  [ 'json', 30, [ 0, 5, 20 ], [ 'crlf' ], { message: 'references: 31 exceeds 30', location: undefined } ],
  [ 'json', 31, [ undefined ], [ 'lf' ], 'one 😀 two&#10;three\n' ],
  [ 'json', 31, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 96 exceeds 0', location: undefined } ],
  [ 'json', 31, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 96 exceeds 5', location: undefined } ],
  [ 'json', 31, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 96 exceeds 20', location: undefined } ],
  [ 'json', 50, [ undefined ], [ 'crlf' ], { message: 'references: 51 exceeds 50', location: undefined } ],
  [ 'json', 51, [ undefined ], [ 'crlf' ], 'one 😀 two&#10;three\r\n' ],
  [ 'rtf', 0, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'rtf', 1, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 2 exceeds 1', location: undefined } ],
  [ 'rtf', 2, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: '/input:1:1' } ],
  [ 'rtf', 12, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 13 exceeds 12', location: '/input:1:1' } ],
  [ 'rtf', 13, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 15 exceeds 13', location: undefined } ],
  [ 'rtf', 28, [ undefined, 20 ], [ 'lf' ], { message: 'references: 29 exceeds 28', location: undefined } ],
  [ 'rtf', 28, [ 20 ], [ 'crlf' ], { message: 'references: 29 exceeds 28', location: undefined } ],
  [ 'rtf', 29, [ undefined ], [ 'lf' ], 'one\ntwo\n\nthree\n' ],
  [ 'rtf', 24, [ 0, 5 ], [ 'lf', 'crlf' ], { message: 'references: 25 exceeds 24', location: undefined } ],
  [ 'rtf', 25, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 18 exceeds 0', location: undefined } ],
  [ 'rtf', 25, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 18 exceeds 5', location: undefined } ],
  [ 'rtf', 29, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 30 exceeds 20', location: undefined } ],
  [ 'rtf', 43, [ undefined ], [ 'crlf' ], { message: 'references: 44 exceeds 43', location: undefined } ],
  [ 'rtf', 44, [ undefined ], [ 'crlf' ], 'one\r\ntwo\r\n\r\nthree\r\n' ],
  [ 'csv', 0, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'csv', 2, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: undefined } ],
  [ 'csv', 3, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 4 exceeds 3', location: '/input:1:1' } ],
  [ 'csv', 15, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 16 exceeds 15', location: '/input:1:1' } ],
  [ 'csv', 16, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 17 exceeds 16', location: undefined } ],
  [ 'csv', 25, [ undefined ], [ 'lf' ], { message: 'references: 26 exceeds 25', location: undefined } ],
  [ 'csv', 26, [ undefined ], [ 'lf' ], '| one 😀 two<br />three |\n| --- |\n' ],
  [ 'csv', 17, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 2 exceeds 0', location: undefined } ],
  [ 'csv', 17, [ 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 18 exceeds 17', location: undefined } ],
  [ 'csv', 18, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 18 exceeds 5', location: undefined } ],
  [ 'csv', 18, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 30 exceeds 20', location: undefined } ],
  [ 'csv', 58, [ undefined ], [ 'crlf' ], { message: 'references: 59 exceeds 58', location: undefined } ],
  [ 'csv', 59, [ undefined ], [ 'crlf' ], '| one 😀 two<br />three |\r\n| --- |\r\n' ],
  [ 'tsv', 0, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'tsv', 2, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: undefined } ],
  [ 'tsv', 3, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 4 exceeds 3', location: '/input:1:1' } ],
  [ 'tsv', 19, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 20 exceeds 19', location: '/input:1:1' } ],
  [ 'tsv', 20, [ undefined, 0, 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 21 exceeds 20', location: undefined } ],
  [ 'tsv', 33, [ undefined ], [ 'lf' ], { message: 'references: 34 exceeds 33', location: undefined } ],
  [ 'tsv', 34, [ undefined ], [ 'lf' ], '| "one 😀 two |\n| --- |\n| three" |\n' ],
  [ 'tsv', 21, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 2 exceeds 0', location: undefined } ],
  [ 'tsv', 21, [ 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 22 exceeds 21', location: undefined } ],
  [ 'tsv', 22, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 24 exceeds 5', location: undefined } ],
  [ 'tsv', 22, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 24 exceeds 20', location: undefined } ],
  [ 'tsv', 67, [ undefined ], [ 'crlf' ], { message: 'references: 68 exceeds 67', location: undefined } ],
  [ 'tsv', 68, [ undefined ], [ 'crlf' ], '| "one 😀 two |\r\n| --- |\r\n| three" |\r\n' ]
] as const).filter(([from]) => to === "gfm" || from === "json"))("preserves %s-to-GFM reference and output error order at quota %s", async (from, references, outputCaps, eols, expected) => {
  const value = "one 😀 two\nthree";
  const source = from === "json" ? JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: [{t: "Str", c: value}]}]})
    : from === "rtf" ? String.raw`{\rtf1 one two\par three}` : '"' + value + '"';
  for (const eol of eols) for (const outputBytes of outputCaps) {
    const input = {bytes: new TextEncoder().encode(source), source: "/input"};
    const options: ConversionOptions = {from, to, wrap: "auto", columns: 5, eol};
    const limits = {references, ...(outputBytes === undefined ? {} : {outputBytes})};
    const fs = createMemoryFuseFileSystem(); let text = "";
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    try {
      const actual = await convertToOutput([input], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
        async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
      }}).catch(error => error);
      expect(acquire).not.toHaveBeenCalled();
      if (typeof expected === "string") {
        expect(actual).not.toBeInstanceOf(Error); expect(text).toBe(expected);
      } else {
        expect(actual, JSON.stringify({eol, references, outputBytes})).toMatchObject({code: "E_LIMIT", ...expected});
        expect(text).toBe("");
      }
    } finally {acquire.mockRestore();}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

it.each(fixtures.map((blocks, index) => ({blocks, index})).filter(({index}) => to === "gfm" || index === 0))("preserves GFM expansion and output error order for fixture $index", async ({blocks}) => {
  const wire = await writeDocument({blocks, metadata: {}, resources: []}, {to: "json"}, {});
  if (wire.kind !== "text") throw new Error("Expected JSON");
  const input = {bytes: new TextEncoder().encode(wire.text)}, conversion = {from: "json", to};
  for (const lossy of [true, false]) for (const outputBytes of [0, 5, 12, 15, 20, 40]) for (const references of [0, 4, 8, 16, 32, 64, 128, 256, 1024]) {
    const options = {...conversion, lossy};
    const limits = {outputBytes, references}, expected = await convert([input], options, {limits}).catch(error => error);
    const fs = createMemoryFuseFileSystem(); let text = "";
    const actual = await convertToOutput([input], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
    }}).catch(error => error);
    if (expected instanceof Error) {
      expect(actual, JSON.stringify(limits)).toMatchObject({code: (expected as Error & {code: string}).code, message: expected.message, location: (expected as Error & {location?: string}).location});
      expect(text).toBe("");
    } else {expect(actual).not.toBeInstanceOf(Error); expect(text).toBe(expected.text);}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

});

describe.each(["gfm", "markdown", "gfm+pipe_tables"])("%s byte quotas", to => {
// Tables are enabled by default; the alias and explicit default keep the table control.
it.each(fixtures.map((blocks, index) => ({blocks, index})).filter(({index}) => to === "gfm" || index === 0))("retains GFM byte thresholds for fixture $index", async ({blocks}) => {
  const wire = await writeDocument({blocks, metadata: {}, resources: []}, {to: "json"}, {});
  if (wire.kind !== "text") throw new Error("Expected JSON");
  for (const outputBytes of [undefined, 0, 256]) for (const writerOptions of [{}, {wrap: "auto", columns: 8}, {wrap: "preserve", eol: "crlf"}] as Partial<ConversionOptions>[]) {
    const options = {from: "json", to, lossy: true, ...writerOptions} as ConversionOptions;
    const input = {bytes: new TextEncoder().encode(wire.text), source: "/input.json"};
    const boundaries = new Set<number>([0, 1, 1000000]), original = ExecutionContext.prototype.charge;
    const trace = vi.spyOn(ExecutionContext.prototype, "charge").mockImplementation(function(this: ExecutionContext, ...args) {
      const result = original.apply(this, args);
      if (args[0] === "retainedBytes") {const used = 1000000 - this.remaining("retainedBytes"); if (Number.isFinite(used)) {boundaries.add(used); boundaries.add(used - 1);}}
      return result;
    });
    try {await convert([input], options, {limits: {retainedBytes: 1000000, ...(outputBytes === undefined ? {} : {outputBytes})}, output: {async write() {}, async close() {}, async abort() {}}}).catch(error => {expect(["E_LIMIT", "E_UNSUPPORTED_FEATURE", "E_CAPABILITY"]).toContain(error.code);});}
    finally {trace.mockRestore();}
    const values = [...boundaries].filter(value => value >= 0).sort((a,b) => a-b);
    for (const retainedBytes of values.filter((_, index) => index % Math.ceil(values.length / 24) === 0 || index >= values.length - 32)) {
      const expectedBytes: number[] = [], actualBytes: number[] = [], fs = createMemoryFuseFileSystem();
      const sink = (bytes: number[]) => ({async write(chunk: Uint8Array) {bytes.push(...chunk);}, async close() {}, async abort() {}});
      const expected = await convert([input], options, {limits: {retainedBytes, ...(outputBytes === undefined ? {} : {outputBytes})}, output: sink(expectedBytes)}).catch(error => error);
      const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
      try {
        const actual = await convertToOutput([input], options, {limits: {retainedBytes, ...(outputBytes === undefined ? {} : {outputBytes})}, workingFiles: {fs, directory: "/"}, output: sink(actualBytes)}).catch(error => error);
        expect(acquire.mock.calls.length).toBe(0);
        if (expected instanceof Error) expect(actual, JSON.stringify({retainedBytes, writerOptions})).toMatchObject({code: (expected as {code?: string}).code, message: expected.message, location: (expected as {location?: string}).location});
        else {expect(actual).not.toBeInstanceOf(Error); expect(actual.diagnostics).toEqual(expected.diagnostics);}
        expect(actualBytes).toEqual(expectedBytes);
      } finally {acquire.mockRestore();}
      expect(await readFuseDirectory(fs, "/")).toEqual([]);
    }
  }
});

});
