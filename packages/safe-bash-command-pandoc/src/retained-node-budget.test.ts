import {expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";
import {createLuaFilterCapability} from "./lua-filters.js";
import type {ConversionOptions, InputSource, FilterCapability} from "./types.js";

const encoder = new TextEncoder();
const sources = {
  json: '{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[{"t":"Para","c":[{"t":"Str","c":"one"}]}]}',
  rtf: String.raw`{\rtf1 one}`,
  csv: 'one two,three\nfour,five',
  tsv: 'one two\tthree\nfour\tfive'
};
it.each(Object.entries(sources).flatMap(([from, source]) => ["none", "typed", "raw", "file", "variables"].map(kind => ({from, source, kind}))))
("preserves node budgets for $from with $kind metadata", async ({from, source, kind}) => {
  const options: ConversionOptions = {from, to: "json",
    ...(kind === "typed" ? {metadata: {nested: {t: "MetaMap" as const, c: {list: {t: "MetaList" as const, c: [{t: "MetaString" as const, c: "value"}]}}}}} : {}),
    ...(kind === "raw" ? {metadataJson: [{nested: {list: ["value"]}}]} : {}),
    ...(kind === "file" ? {metadataFiles: [{bytes: encoder.encode('{"nested":{"list":["value"]}}'), source: "meta.json"}]} : {}),
    ...(kind === "variables" ? {variables: {nested: {list: ["value"]}}} : {})};
  for (const nodes of [0, 32, 1024]) {
    const inputs = [{bytes: encoder.encode(source), source: `/input.${from}`}];
    const result = await compare(inputs, options, nodes);
    if (nodes === 1024) expect(result).not.toBeInstanceOf(Error);
  }
});

async function compare(inputs: InputSource[], options: ConversionOptions, nodes: number, filters?: FilterCapability) {
  const expected = await convert(inputs, options, {limits: {nodes}, ...(filters ? {filters} : {})}).catch(error => error);
  const fs = createMemoryFuseFileSystem(); let output = "";
  const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
  try {
    const actual = await convertToOutput(inputs, options, {limits: {nodes}, ...(filters ? {filters} : {}), workingFiles: {fs, directory: "/", cacheBytes: 16384},
      output: {async write(bytes) {output += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}}}).catch(error => error);
    expect(acquire, `nodes=${nodes}`).not.toHaveBeenCalled();
    if (expected instanceof Error) expect(actual, `nodes=${nodes}`).toMatchObject({code: (expected as Error & {code: string}).code, message: expected.message, location: (expected as Error & {location?: string}).location});
    else {expect(actual, `nodes=${nodes}`).not.toBeInstanceOf(Error); expect(output).toBe(expected.text);}
  } finally {acquire.mockRestore();}
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
  return expected;
}

// Keep zero, reader/resource accounting phases, and both sides of the final outcome boundary.
it.each([
  ["rtf-resources", [0, 1, 2, 43, 44, 45, 46, 47, 57, 58, 149]],
  ["multi-csv", [0, 1, 4, 5, 91, 92, 93, 94, 95, 96, 191, 192, 1024]],
  ["empty-json", [0, 10, 11, 149]],
  ["unknown", [0, 20, 21, 149]],
  ["unicode", [0, 20, 21, 149]],
  ["enum", [0, 24, 25, 149]],
  ["metadata-null", [0, 1, 149]]
] as const)("preserves node budgets for %s", async (kind, limits) => {
  let from = "json", source = sources.json, count = 1;
  if (kind === "rtf-resources") {from = "rtf"; source = String.raw`{\rtf1 before{\pict\pngblip 89504e470d0a1a0a}after{\pict\pngblip 89504e470d0a1a0a}}`;}
  if (kind === "multi-csv") {from = "csv"; source = "one\ntwo"; count = 2;}
  if (kind === "empty-json") source = '{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[]}';
  if (kind === "unknown") source = source.replace('"Para"', '"Unknown"');
  if (kind === "unicode") source = source.replace('"one"', '"\\ud800"');
  if (kind === "enum") source = '{"pandoc-api-version":[1,23,1,2],"meta":{},"blocks":[{"t":"Para","c":[{"t":"Math","c":[{"t":"InlineMath"},"x"]}]}]}';
  const options: ConversionOptions = {from, to: "plain", lossy: true, ...(kind === "metadata-null" ? {metadataJson: [{value: [null]}]} : {})};
  for (const nodes of limits) {
    const result = await compare(Array.from({length: count}, () => ({bytes: encoder.encode(source), source: "/input"})), options, nodes);
    if (kind === "multi-csv" && nodes >= 192) expect(result).not.toBeInstanceOf(Error);
  }
});

it.each(["json", "rtf"])("retains %s node budgets with real Lua filters", async from => {
  const source = sources[from as "json" | "rtf"];
  for (const nodes of [0, 32, 1024]) {
    const filters = createLuaFilterCapability({readStream: () => [encoder.encode("function Str(el) el.text = string.upper(el.text); return el end")]});
    const result = await compare([{bytes: encoder.encode(source), source: "/input"}], {from, to: "json", filters: [{kind: "lua", path: "/filter.lua"}]}, nodes, filters);
    if (nodes === 1024) expect(result).not.toBeInstanceOf(Error);
  }
});

// Immediately below and at each descriptor error's precedence boundary.
it.each([
  ["unsafe", [0, 11, 12, 31]],
  ["symbol", [0, 10, 11, 31]],
  ["cycle", [0, 12, 13, 31]],
  ["sparse", [0, 11, 12, 31]],
  ["accessor", [0, 5, 6, 31]]
] as const)("preserves typed metadata descriptor precedence with node limits (%s)", async (kind, limits) => {
  const metadata: Record<string | symbol, unknown> = {value: {t: "MetaString", c: "value"}};
  if (kind === "unsafe") Object.defineProperty(metadata, "constructor", {enumerable: true, value: {t: "MetaString", c: "bad"}});
  if (kind === "symbol") metadata[Symbol("extra")] = true;
  if (kind === "cycle") metadata.loop = metadata;
  if (kind === "sparse") metadata.value = {t: "MetaList", c: new Array(1)};
  if (kind === "accessor") Object.defineProperty(metadata, "value", {enumerable: true, get() {throw new Error("Getter must not execute");}});
  for (const nodes of limits) await compare([{bytes: encoder.encode(sources.json)}], {from: "json", to: "json", metadata: metadata as NonNullable<ConversionOptions["metadata"]>}, nodes);
});

it.each(["csv", "tsv"])("validates zero-input %s node budgets without charging the aggregate", async from => {
  for (const nodes of [0, 1, 2, 3, 4, 5, 6, 7, 15]) await compare([], {from, to: "json"}, nodes);
});
