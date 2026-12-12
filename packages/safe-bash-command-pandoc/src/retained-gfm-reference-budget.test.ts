import {describe, expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import type {ConversionOptions} from "./types.js";
describe.each(["gfm", "markdown"])("%s", to => {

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

});
