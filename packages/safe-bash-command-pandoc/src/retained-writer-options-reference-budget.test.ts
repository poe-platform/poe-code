import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import type {ConversionOptions} from "./types.js";
import {ExecutionContext} from "./execution.js";

const cases: {to: string; writerOptions: Partial<ConversionOptions>}[] = [
  ...["commonmark", "gfm", "rst", "latex"].map(to => ({to, writerOptions: {standalone: true, toc: true, ascii: true, wrap: to === "rst" || to === "latex" ? "none" as const : "auto" as const, columns: 12, rawContent: "retain" as const}})),
  ...["rtf", "odt"].map(to => ({to, writerOptions: {standalone: true}}))
];
it.each(cases)("retains remaining $to writer options", async ({to, writerOptions}) => {
  const input = {bytes: new TextEncoder().encode(JSON.stringify({"pandoc-api-version": [1, 23, 1, 2], meta: {}, blocks: [{t: "Para", c: [{t: "Str", c: "😀é body"}]}]}))};
  for (const outputBytes of [undefined, 0, 50, 150, 1000]) for (const references of [0, 80, 1000]) {
    const options = {from: "json", to, ...writerOptions}, limits = {references, ...(outputBytes === undefined ? {} : {outputBytes})};
    const expected = await convert([input], options, {limits}).catch(error => error);
    if (references === 1000 && outputBytes === undefined) expect(expected).not.toBeInstanceOf(Error);
    const fs = createMemoryFuseFileSystem(), bytes: number[] = [];
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    try {
      const actual = await convertToOutput([input], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
        async write(chunk) {bytes.push(...chunk);}, async close() {}, async abort() {}
      }}).catch(error => error);
      expect(acquire.mock.calls.length).toBe(0);
      if (expected instanceof Error) {
        expect(actual, JSON.stringify(limits)).toMatchObject({code: (expected as {code?: string}).code, message: expected.message, location: (expected as {location?: string}).location});
        expect(bytes).toEqual([]);
      } else {
        expect(actual, JSON.stringify(limits)).not.toBeInstanceOf(Error);
        expect(actual.diagnostics).toEqual(expected.diagnostics);
        expect(Uint8Array.from(bytes)).toEqual(expected.kind === "text" ? new TextEncoder().encode(expected.text) : expected.bytes);
      }
    } finally {acquire.mockRestore();}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

it.each(cases)("retains byte quotas with $to writer options", async ({to, writerOptions}) => {
  const input = {source: "/input.json", bytes: new TextEncoder().encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {title: {t: "MetaString", c: "Title 😀"}}, blocks: [
    {t: "Header", c: [2, ["heading", [], []], [{t: "Str", c: "Heading é"}]]},
    {t: "Para", c: [{t: "Str", c: "😀é body one two three four five"}, {t: "Space"}, {t: "Link", c: [["", [], []], [{t: "Str", c: "link"}], ["https://example.test", to === "rtf" ? "" : "title"]]}]}
  ]}))};
  const options = {from: "json", to, lossy: true, ...writerOptions}, ceiling = 2000000;
  const sink = (bytes: number[]) => ({async write(chunk: Uint8Array) {bytes.push(...chunk);}, async close() {}, async abort() {}});
  for (const retainedBytes of [0, 4096, ceiling]) {
    const fs = createMemoryFuseFileSystem(), expectedBytes: number[] = [], actualBytes: number[] = [];
    const expected = await convert([input], options, {limits: {retainedBytes}, output: sink(expectedBytes)}).catch(error => error);
    if (retainedBytes === ceiling) expect(expected).not.toBeInstanceOf(Error);
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    try {
      const actual = await convertToOutput([input], options, {limits: {retainedBytes}, workingFiles: {fs, directory: "/"}, output: sink(actualBytes)}).catch(error => error);
      expect(acquire, String(retainedBytes)).not.toHaveBeenCalled();
      if (expected instanceof Error) expect(actual, String(retainedBytes)).toMatchObject({code: (expected as {code?: string}).code, message: expected.message, location: (expected as {location?: string}).location});
      else {expect(actual, String(retainedBytes)).not.toBeInstanceOf(Error); expect(actual.diagnostics).toEqual(expected.diagnostics);}
      expect(actualBytes).toEqual(expectedBytes);
    } finally {acquire.mockRestore();}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});
