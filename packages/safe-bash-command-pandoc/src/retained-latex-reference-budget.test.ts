import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import type {ConversionOptions} from "./types.js";
// Keep both sides of reader/writer failure-site and output transitions across LF/CRLF and output caps.
it.each([
  {from: "json", quotas: [0, 1, 2, 3, 25, 26, 27, 30, 31, 41, 42, 43, 58, 59, 99]},
  {from: "rtf", quotas: [0, 1, 2, 12, 13, 14, 15, 17, 18, 19, 20, 21, 22, 23, 27, 28, 29, 43, 44, 99]},
  {from: "csv", quotas: [0, 1, 2, 3, 15, 16, 17, 18, 19, 20, 22, 23, 24, 25, 26, 28, 29, 30, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 99]},
  {from: "tsv", quotas: [0, 1, 2, 3, 19, 20, 21, 22, 23, 24, 27, 28, 29, 30, 31, 33, 34, 35, 36, 37, 38, 39, 40, 41, 46, 47, 48, 49, 50, 99]}
].flatMap(({from, quotas}) => [undefined, 0, 5, 20].map(outputBytes => ({from, quotas, outputBytes}))))
("preserves $from-to-LaTeX reference and output error order at $outputBytes", async ({from, quotas, outputBytes}) => {
  const value = "one 😀 two\nthree";
  const source = from === "json" ? JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: [{t: "Str", c: value}]}]})
    : from === "rtf" ? String.raw`{\rtf1 one two\par three}` : '"' + value + '"';
  for (const eol of ["lf", "crlf"] as const) for (const references of quotas) {
    const input = {bytes: new TextEncoder().encode(source), source: "/input"};
    const options: ConversionOptions = {from, to: "latex", eol};
    const limits = {references, ...(outputBytes === undefined ? {} : {outputBytes})};
    const expected = await convert([input], options, {limits}).catch(error => error);
    const fs = createMemoryFuseFileSystem(); let text = "";
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    try {
      const actual = await convertToOutput([input], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
        async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
      }}).catch(error => error);
      expect(acquire).not.toHaveBeenCalled();
      if (expected instanceof Error) {
        expect(actual, JSON.stringify({eol, references})).toMatchObject({code: (expected as Error & {code: string}).code, message: expected.message, location: (expected as Error & {location?: string}).location});
        expect(text).toBe("");
      } else {expect(actual).not.toBeInstanceOf(Error); expect(text).toBe(expected.text);}
    } finally {acquire.mockRestore();}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});
