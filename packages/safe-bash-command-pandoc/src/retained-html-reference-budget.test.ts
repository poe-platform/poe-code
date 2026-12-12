import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput, writeDocument} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import type {Block, Inline, Attr} from "./ast-types.js";
import type {ConversionOptions} from "./types.js";
const attr: Attr = ["", [], []];
const str = (c: string): Inline => ({t: "Str", c});
const para = (...c: Inline[]): Block => ({t: "Para", c});
const row = (text: string): [Attr, [Attr, "AlignDefault", number, number, Block[]][]] => [attr, [[attr, "AlignDefault", 1, 1, [para(str(text)), para(str("tail"))]]]];
const fixtures: Block[][] = [
  // 24 × 11 escaped UTF-16 units crosses the 256-unit quota-aware flush.
  [para(str("<&😀".repeat(24)))],
  [{t: "Header", c: [1, attr, [str("title")]]}, {t: "Header", c: [2, attr, [str("title")]]}, para({t: "Math", c: ["InlineMath", "x<y"]})],
  [para({t: "Span", c: [["id", ["wide", "x"], [["data-name", "\"&"]]], [str("value")]]})],
  [], [para(str("one two")), {t: "Plain", c: []}, para(str("last"))],
  [para({t: "Quoted", c: ["DoubleQuote", [{t: "Emph", c: [str("quoted")]}]]}, {t: "Image", c: [attr, [], ["pic", "title"]]}, {t: "Note", c: [para(str("note"))]})],
  [{t: "BulletList", c: [[{t: "Plain", c: [str("outer")]}, {t: "OrderedList", c: [[3, "Decimal", "Period"], [[para(str("inner"))], []]]}], []]}],
  [{t: "CodeBlock", c: [attr, "\n a\n\tb \n"]}, {t: "BlockQuote", c: [para(str("quoted")), {t: "Div", c: [attr, [para(str("div"))]]}]}],
  [{t: "LineBlock", c: [[str("one")], [], [str("three")]]}, {t: "DefinitionList", c: [[[str("term")], [[para(str("first")), para(str("second"))], []]]]}],
  [{t: "Figure", c: [attr, [[str("short")], [para(str("long"))]], [para(str("body"))]]}],
  [{t: "Table", c: [attr, [[str("short")], [para(str("long"))]], [["AlignDefault", {t: "ColWidthDefault"}]], [attr, [row("head")]], [[attr, 0, [row("body-head")], [row("body")]]], [attr, [row("foot")]]]}],
  [{t: "Table", c: [attr, [null, []], [], [attr, [[attr, []]]], [[attr, 0, [], [[attr, []]]]], [attr, [[attr, []]]]]}],
  [para({t: "RawInline", c: ["html", ""]}), {t: "RawBlock", c: ["html", "raw\n"]}]
];
it.each(fixtures.map((blocks, index) => ({blocks, index})))("retains HTML reference thresholds for fixture $index", async ({blocks, index}) => {
  // CRLF publication charges one reference per character at the same failure site.
  // Keep its first and last failure; earlier reader/writer thresholds remain exhaustive.
  const [firstCrlfFailure, lastCrlfFailure] = ([
    [38, 502],
    [149, 783],
    [70, 359],
    [20, 236],
    [61, 304],
    [128, 653],
    [99, 413],
    [93, 406],
    [110, 445],
    [78, 361],
    [330, 831],
    [95, 412],
    [52, 281]
  ] as const)[index]!;
  const wire = await writeDocument({blocks, metadata: {}, resources: []}, {to: "json"}, {});
  if (wire.kind !== "text") throw new Error("Expected JSON");
  for (const options of [{}, {ascii: true}, {standalone: true, toc: true, numberSections: true, eol: "crlf"}] as Partial<ConversionOptions>[]) {
    const conversion = {from: "json", to: "html5", rawContent: "retain", ...options} as ConversionOptions;
    const input = {bytes: new TextEncoder().encode(wire.text), source: "/input.json"};
    for (let references = 0; ; references++) {
      if (options.eol === "crlf" && references > firstCrlfFailure && references < lastCrlfFailure) continue;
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
      if (!(expected instanceof Error)) break;
    }
  }
});

// Recorded buffered outcomes at both sides of reference, output and location transitions.
it.each(([
  [ 'json', 0, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'json', 2, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: undefined } ],
  [ 'json', 3, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 4 exceeds 3', location: '/input:1:1' } ],
  [ 'json', 25, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 26 exceeds 25', location: '/input:1:1' } ],
  [ 'json', 26, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 27 exceeds 26', location: undefined } ],
  [ 'json', 29, [ undefined, 128 ], [ 'lf' ], { message: 'references: 30 exceeds 29', location: undefined } ],
  [ 'json', 30, [ undefined, 128 ], [ 'lf' ], '<p>one &#128512; two\nthree</p>\n' ],
  [ 'json', 27, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 3 exceeds 0', location: undefined } ],
  [ 'json', 27, [ 5, 20 ], [ 'lf', 'crlf' ], { message: 'references: 28 exceeds 27', location: undefined } ],
  [ 'json', 28, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 26 exceeds 5', location: undefined } ],
  [ 'json', 28, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 26 exceeds 20', location: undefined } ],
  [ 'json', 60, [ undefined, 128 ], [ 'crlf' ], { message: 'references: 61 exceeds 60', location: undefined } ],
  [ 'json', 61, [ undefined, 128 ], [ 'crlf' ], '<p>one &#128512; two\r\nthree</p>\r\n' ],
  [ 'rtf', 0, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'rtf', 1, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 2 exceeds 1', location: undefined } ],
  [ 'rtf', 2, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: '/input:1:1' } ],
  [ 'rtf', 12, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 13 exceeds 12', location: '/input:1:1' } ],
  [ 'rtf', 13, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 15 exceeds 13', location: undefined } ],
  [ 'rtf', 22, [ undefined, 128 ], [ 'lf' ], { message: 'references: 23 exceeds 22', location: undefined } ],
  [ 'rtf', 23, [ undefined, 128 ], [ 'lf' ], '<p>one two</p>\n<p>three</p>\n' ],
  [ 'rtf', 14, [ 0 ], [ 'lf', 'crlf' ], { message: 'references: 15 exceeds 14', location: undefined } ],
  [ 'rtf', 15, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 3 exceeds 0', location: undefined } ],
  [ 'rtf', 15, [ 5 ], [ 'lf', 'crlf' ], { message: 'references: 16 exceeds 15', location: undefined } ],
  [ 'rtf', 16, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 6 exceeds 5', location: undefined } ],
  [ 'rtf', 20, [ 20 ], [ 'lf', 'crlf' ], { message: 'references: 21 exceeds 20', location: undefined } ],
  [ 'rtf', 21, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 23 exceeds 20', location: undefined } ],
  [ 'rtf', 50, [ undefined, 128 ], [ 'crlf' ], { message: 'references: 51 exceeds 50', location: undefined } ],
  [ 'rtf', 51, [ undefined, 128 ], [ 'crlf' ], '<p>one two</p>\r\n<p>three</p>\r\n' ],
  [ 'csv', 0, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'csv', 2, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: undefined } ],
  [ 'csv', 3, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 4 exceeds 3', location: '/input:1:1' } ],
  [ 'csv', 15, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 16 exceeds 15', location: '/input:1:1' } ],
  [ 'csv', 16, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 17 exceeds 16', location: undefined } ],
  [ 'csv', 38, [ undefined, 128 ], [ 'lf' ], { message: 'references: 39 exceeds 38', location: undefined } ],
  [ 'csv', 39, [ undefined, 128 ], [ 'lf' ], '<table>\n<thead>\n<tr>\n<th>one &#128512; two<br>three</th>\n</tr>\n</thead>\n<tbody>\n</tbody>\n</table>\n' ],
  [ 'csv', 17, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 6 exceeds 0', location: undefined } ],
  [ 'csv', 17, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 6 exceeds 5', location: undefined } ],
  [ 'csv', 21, [ 20 ], [ 'lf', 'crlf' ], { message: 'references: 22 exceeds 21', location: undefined } ],
  [ 'csv', 22, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 21 exceeds 20', location: undefined } ],
  [ 'csv', 136, [ undefined, 128 ], [ 'crlf' ], { message: 'references: 137 exceeds 136', location: undefined } ],
  [ 'csv', 137, [ undefined, 128 ], [ 'crlf' ], '<table>\r\n<thead>\r\n<tr>\r\n<th>one &#128512; two<br>three</th>\r\n</tr>\r\n</thead>\r\n<tbody>\r\n</tbody>\r\n</table>\r\n' ],
  [ 'tsv', 0, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 1 exceeds 0', location: undefined } ],
  [ 'tsv', 2, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 3 exceeds 2', location: undefined } ],
  [ 'tsv', 3, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 4 exceeds 3', location: '/input:1:1' } ],
  [ 'tsv', 19, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 20 exceeds 19', location: '/input:1:1' } ],
  [ 'tsv', 20, [ undefined, 0, 5, 20, 128 ], [ 'lf', 'crlf' ], { message: 'references: 21 exceeds 20', location: undefined } ],
  [ 'tsv', 47, [ undefined, 128 ], [ 'lf' ], { message: 'references: 48 exceeds 47', location: undefined } ],
  [ 'tsv', 48, [ undefined, 128 ], [ 'lf' ], '<table>\n<thead>\n<tr>\n<th>"one &#128512; two</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>three"</td>\n</tr>\n</tbody>\n</table>\n' ],
  [ 'tsv', 21, [ 0 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 6 exceeds 0', location: undefined } ],
  [ 'tsv', 21, [ 5 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 6 exceeds 5', location: undefined } ],
  [ 'tsv', 25, [ 20 ], [ 'lf', 'crlf' ], { message: 'references: 26 exceeds 25', location: undefined } ],
  [ 'tsv', 26, [ 20 ], [ 'lf', 'crlf' ], { message: 'outputBytes: 21 exceeds 20', location: undefined } ],
  [ 'tsv', 164, [ undefined ], [ 'crlf' ], { message: 'references: 165 exceeds 164', location: undefined } ],
  [ 'tsv', 165, [ undefined ], [ 'crlf' ], '<table>\r\n<thead>\r\n<tr>\r\n<th>"one &#128512; two</th>\r\n</tr>\r\n</thead>\r\n<tbody>\r\n<tr>\r\n<td>three"</td>\r\n</tr>\r\n</tbody>\r\n</table>\r\n' ],
  [ 'tsv', 163, [ 128 ], [ 'crlf' ], { message: 'references: 164 exceeds 163', location: undefined } ],
  [ 'tsv', 164, [ 128 ], [ 'crlf' ], { message: 'outputBytes: 129 exceeds 128', location: undefined } ]
] as const))("preserves %s-to-HTML reference and output error order at quota %s", async (from, references, outputCaps, eols, expected) => {
  const value = "one 😀 two\nthree";
  const source = from === "json" ? JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: [{t: "Str", c: value}]}]})
    : from === "rtf" ? String.raw`{\rtf1 one two\par three}` : '"' + value + '"';
  for (const eol of eols) for (const outputBytes of outputCaps) {
    const input = {bytes: new TextEncoder().encode(source), source: "/input"};
    const options: ConversionOptions = {from, to: "html5", ascii: true, eol};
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

it.each(["json", "csv", "tsv"].flatMap(from => (from === "json" ? ["nul", "warning", "uri"] : ["nul"]).map(kind => ({from, kind}))))("preserves $from HTML reference-limit precedence before $kind errors", async ({from, kind}) => {
  const blocks = kind === "uri" ? [{t: "Para", c: [{t: "Link", c: [["", [], []], [], ["javascript:alert(1)", ""]]}]}]
    : kind === "warning" ? [{t: "RawBlock", c: ["html", "<b>x</b>"]}]
    : [{t: "Para", c: [{t: "Str", c: "&".repeat(600) + "\0"}]}];
  const input = {bytes: new TextEncoder().encode((from === "json" ? JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks}) : "&".repeat(600) + "\0"))};
  const options: ConversionOptions = {from, to: "html5", rawContent: "retain", failIfWarnings: true, eol: "crlf"};
  for (let references = 0; references < 100; references++) {
    const expected = await convert([input], options, {limits: {references}}).catch(error => error);
    const fs = createMemoryFuseFileSystem();
    const actual = await convertToOutput([input], options, {limits: {references}, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
      async write() {throw new Error("Output forbidden");}, async close() {}, async abort() {}
    }}).catch(error => error);
    expect(actual, String(references)).toMatchObject({code: expected.code, message: expected.message, location: expected.location});
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

it.each(fixtures.map((blocks, index) => ({blocks, index})))("retains HTML byte thresholds for fixture $index", async ({blocks}) => {
  const wire = await writeDocument({blocks, metadata: {}, resources: []}, {to: "json"}, {});
  if (wire.kind !== "text") throw new Error("Expected JSON");
  for (const outputBytes of [undefined, 0, 256]) for (const writerOptions of [{}, {ascii: true}, {standalone: true, toc: true, numberSections: true, eol: "crlf"}] as Partial<ConversionOptions>[]) {
    const options = {from: "json", to: "html5", rawContent: "retain", ...writerOptions} as ConversionOptions;
    const input = {bytes: new TextEncoder().encode(wire.text), source: "/input.json"};
    const boundaries = new Set<number>([0, 1, 1000000]), original = ExecutionContext.prototype.charge;
    const trace = vi.spyOn(ExecutionContext.prototype, "charge").mockImplementation(function(this: ExecutionContext, ...args) {
      const result = original.apply(this, args);
      if (args[0] === "retainedBytes") {const used = 1000000 - this.remaining("retainedBytes"); if (Number.isFinite(used)) {boundaries.add(used); boundaries.add(used - 1);}}
      return result;
    });
    try {await convert([input], options, {limits: {retainedBytes: 1000000, ...(outputBytes === undefined ? {} : {outputBytes})}, output: {async write() {}, async close() {}, async abort() {}}}).catch(error => {if (outputBytes === undefined) throw error; expect(error.code).toBe("E_LIMIT");});}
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
