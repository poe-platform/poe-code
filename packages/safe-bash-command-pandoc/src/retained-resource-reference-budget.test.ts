import { resourceFilesFor } from "../test/resource-files.js";
import * as fuse from "@poe-code/safe-fs/core";
import {afterEach, expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {createLuaFilterCapability} from "./lua-filters.js";
import {ExecutionContext} from "./execution.js";

afterEach(() => vi.restoreAllMocks());

const segment = (marker: number, data: number[]) => [255, marker, (data.length + 2) >>> 8, (data.length + 2) & 255, ...data];
const picture = new Uint8Array([255,216,...segment(219,[0,...Array<number>(64).fill(1)]),...segment(192,[8,0,1,0,1,1,1,0x11,0]),...segment(196,[0,1,...Array<number>(15).fill(0),0,16,1,...Array<number>(15).fill(0),0]),...segment(218,[1,1,0,0,63,0]),0x3f,255,217]);
const image = (url: string) => ({t: "Image", c: [["", [], []], [], [url, ""]]});

it.each(["html5", "rtf", "odt"].flatMap(to => ["file", "data", "search", "intrinsic", "removed"].map(kind => ({to, kind}))))("retains $to $kind resource reference budgets", async ({to, kind}) => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/spill"); await mkdirFusePath(fs, "/images"); await writeFuseFile(fs, "/images/p x.jpg", picture);
  const urls = kind === "data" ? Array<string>(2).fill("data:image/jpeg;base64," + btoa(String.fromCharCode(...picture))) : ["p%20x.jpg?one", "p%20x.jpg#two", "p%20x.jpg?one"];
  const input = {base: "/images", bytes: new TextEncoder().encode(["intrinsic", "removed"].includes(kind) ? String.raw`{\rtf1{\pict\jpegblip ` + [...picture].map(byte => byte.toString(16).padStart(2, "0")).join("") + "}}" : JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: urls.map(image)}]}))};
  const options = {from: ["intrinsic", "removed"].includes(kind) ? "rtf" : "json", to, ...(kind === "removed" ? {filters: [{kind: "lua" as const, path: "/filter.lua"}]} : {}), ...(to === "html5" ? {embedResources: true} : {}), ...(kind === "search" ? {resourcePath: ["/missing", "/images"]} : {})};
  // Removal fails before output for RTF/ODT; only HTML's zero cap changes the order.
  for (const outputBytes of kind === "removed" ? to === "html5" ? [undefined, 0] : [undefined] : [undefined, 0, 1000]) {
  let success = false;
  const beforeOutput = kind === "removed" ? 75 : kind === "intrinsic" ? 13 : kind === "data" ? 52 : 69;
  const required = outputBytes === 0 || to === "odt" ? beforeOutput
    : kind === "removed" ? to === "html5" ? 82 : 75
    : to === "html5" ? kind === "intrinsic" ? 27 : kind === "data" ? 73 : 97
    : kind === "intrinsic" ? 167
    : outputBytes === 1000 ? kind === "data" ? 204 : 221
    : kind === "data" ? 345 : 501;
  // Keep initial exhaustion and both sides of preparation/output transitions.
  // Intermediate RTF hex-byte charges repeat the same emission path.
  const quotas = kind === "removed" ? [required - 1, required]
    : [...new Set([0, 1, beforeOutput - 1, beforeOutput, required - 1, required])];
  for (const references of quotas) {
    const capabilities = {...(kind === "removed" ? {filters: createLuaFilterCapability({readStream: () => [new TextEncoder().encode("function Image(el) return {} end")]})} : {}), resourceFiles: resourceFilesFor(fs), limits: {references, ...(outputBytes === undefined ? {} : {outputBytes})}};
    const expected = await convert([input], options, capabilities).catch(error => error);
    const bytes: number[] = [];
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    const readFile = vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("Whole file forbidden"));
    try {
      const actual = await convertToOutput([input], options, {...capabilities, workingFiles: {fs, directory: "/spill"}, output: {
        async write(chunk) {bytes.push(...chunk);}, async close() {}, async abort() {}
      }}).catch(error => error);
      expect(acquire.mock.calls.length, String(references)).toBe(0); expect(readFile).not.toHaveBeenCalled();
      if (expected instanceof Error) {
        expect(actual, String(references)).toMatchObject({code: (expected as {code?: string}).code, message: expected.message, location: (expected as {location?: string}).location});
        expect(bytes).toEqual([]);
        if (outputBytes !== undefined && expected.message.startsWith("outputBytes:") || kind === "removed" && (expected as {code?: string}).code === "E_RESOURCE") success = true;
      } else {
        expect(actual, String(references)).not.toBeInstanceOf(Error);
        expect(actual.diagnostics).toEqual(expected.diagnostics);
        expect(Uint8Array.from(bytes)).toEqual(expected.kind === "text" ? new TextEncoder().encode(expected.text) : expected.bytes);
        success = true;
      }
    } finally {acquire.mockRestore(); readFile.mockRestore();}
    expect(await readFuseDirectory(fs, "/spill")).toEqual([]);
    expect(success, String(references)).toBe(references === required);
  }
  expect(success).toBe(true);
  }
});

it.each(["html5", "rtf", "odt"].flatMap(to => ["file", "data", "png", "collision", "search", "resolver", ...(to === "html5" ? ["intrinsic"] : [])].map(kind => ({to, kind}))))("retains $to $kind resource byte budgets", async ({to, kind}) => {
  const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/spill"); await mkdirFusePath(fs, "/images"); await mkdirFusePath(fs, "/other");
  const bytes = kind === "png" ? Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAAAAAA6fptVAAAADUlEQVR4AQECAP3/AIAAggCBw24l4AAAAABJRU5ErkJggg=="), c => c.charCodeAt(0)) : picture;
  await writeFuseFile(fs, "/images/p x.jpg", bytes); await writeFuseFile(fs, "/other/p x.jpg", bytes);
  const urls = kind === "data" ? Array<string>(2).fill("data:image/jpeg;base64," + btoa(String.fromCharCode(...bytes))) : kind === "collision" ? ["images/p%20x.jpg?one", "other/p%20x.jpg", "images/p%20x.jpg#two"] : ["p%20x.jpg?one", "p%20x.jpg#two", "p%20x.jpg?one"];
  const input = {base: kind === "collision" ? "/" : "/images", bytes: new TextEncoder().encode(kind === "intrinsic" ? String.raw`{\rtf1{\pict\jpegblip ` + [...bytes].map(byte => byte.toString(16).padStart(2, "0")).join("") + "}}" : JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: urls.map(image)}]}))};
  const resources = kind === "resolver" ? {async resolve() {return bytes;}} : undefined;
  const options = {from: kind === "intrinsic" ? "rtf" : "json", to, ...(to === "html5" ? {embedResources: true} : {}), ...(kind === "search" ? {resourcePath: ["/missing", "/images"]} : {})};
  for (const retainedBytes of [0, 4096, 1000000]) {
    const expectedBytes: number[] = [], actualBytes: number[] = [];
    const sink = (bytes: number[]) => ({async write(chunk: Uint8Array) {bytes.push(...chunk);}, async close() {}, async abort() {}});
    const capabilities = {resourceFiles: resourceFilesFor(fs), ...(resources ? {resources} : {}), limits: {retainedBytes}};
    const expected = await convert([input], options, {...capabilities, output: sink(expectedBytes)}).catch(error => error);
    if (retainedBytes === 1000000) expect(expected).not.toBeInstanceOf(Error);
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    const readFile = vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("Whole file forbidden"));
    try {
      const actual = await convertToOutput([input], options, {...capabilities, workingFiles: {fs, directory: "/spill"}, output: sink(actualBytes)}).catch(error => error);
      expect(acquire).not.toHaveBeenCalled(); expect(readFile).not.toHaveBeenCalled();
      if (expected instanceof Error) expect(actual, String(retainedBytes)).toMatchObject({code: (expected as {code?: string}).code, message: expected.message, location: (expected as {location?: string}).location});
      else {expect(actual).not.toBeInstanceOf(Error); expect(actual.diagnostics).toEqual(expected.diagnostics);}
      expect(actualBytes).toEqual(expectedBytes);
    } finally {acquire.mockRestore(); readFile.mockRestore();}
    expect(await readFuseDirectory(fs, "/spill")).toEqual([]);
  }
});

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({ ...await importOriginal<typeof fuse>() }));
