import * as fuse from "@poe-code/safe-fs/core";
import {afterEach, expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import {convert, convertToOutput} from "./engine.js";
import {ExecutionContext} from "./execution.js";

afterEach(() => vi.restoreAllMocks());

it.each(["empty", "text", "metadata", "long", "unicode", "table"])("retains JSON reference budgets and diagnostics: %s", async kind => {
  const blocks: unknown[] = kind === "empty" ? [] : [{t: "Para", c: [{t: "Str", c: kind === "long" ? "😀".repeat(5000) : kind === "unicode" ? "\ud800" : "value"}]}];
  if (kind === "table") {
    const attr = ["", [], []];
    blocks.splice(0, 1, {t: "Table", c: [attr, [null, []], [[{t: "AlignDefault"}, {t: "ColWidthDefault"}]], [attr, []], [[attr, 0, [], [[attr, [[attr, {t: "AlignDefault"}, 1, 1, []]]]]]], [attr, []]]});
  }
  const meta = kind === "metadata" ? {title: {t: "MetaString", c: "title"}, nested: {t: "MetaMap", c: {x: {t: "MetaBool", c: true}}}} : {};
  const bytes = new TextEncoder().encode(JSON.stringify({"pandoc-api-version": [1,23,1,2], meta, blocks}));
  for (let references = 0; references < 150; references++) {
    const input = {chunks: [bytes.subarray(0, 17), bytes.subarray(17)], source: "/input.json"};
    const options = {from: "json", to: "json"};
    const expected = await convert([input], options, {limits: {references}}).catch(error => error);
    const fs = createMemoryFuseFileSystem(); let text = "";
    const acquire = vi.spyOn(ExecutionContext.prototype, "acquire").mockRejectedValue(new Error("Whole input forbidden"));
    try {
      const actual = await convertToOutput([input], options, {limits: {references}, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
        async write(bytes) {text += new TextDecoder().decode(bytes);}, async close() {}, async abort() {}
      }}).catch(error => error);
      expect(acquire, `references=${references}`).not.toHaveBeenCalled();
      if (expected instanceof Error) expect(actual, `references=${references}`).toMatchObject({code: (expected as Error & {code: string}).code, message: expected.message, location: (expected as Error & {location?: string}).location});
      else {expect(actual, `references=${references}`).not.toBeInstanceOf(Error); expect(text).toBe(expected.text);}
    } finally {acquire.mockRestore();}
    expect(await readFuseDirectory(fs, "/")).toEqual([]);
  }
});

it.each(["success", "producer", "storage", "cancel", "sink"].flatMap(mode => ["json", "rtf", "csv", "tsv"].flatMap(from => ["json", "plain", "html5", "rst", "gfm", "latex", "rtf", "odt", ...(["json", "rtf"].includes(from) ? ["commonmark"] : [])].map(to => ({mode, from, to})))))("bounds $from-to-$to reference-limited input transfers and cleans up on $mode", async ({mode, from, to}) => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const bytes = new TextEncoder().encode(from === "rtf" ? String.raw`{\rtf1 ` + "x".repeat(100000) + "}" : from === "csv" || from === "tsv" ? "x".repeat(100000) : JSON.stringify({"pandoc-api-version": [1,23,1,2], meta: {}, blocks: [{t: "Para", c: [{t: "Str", c: "x".repeat(100000)}]}]}));
  const closed = vi.fn(), close = vi.fn(async () => {}), abort = vi.fn(async () => {});
  let live = 0, writes = 0;
  const open = fs.createAnonymous!.bind(fs);
  vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("Whole file forbidden"));
  const nativeWrite = fs.write!.bind(fs);
  const nativeClose = fs.release.bind(fs);
  vi.spyOn(fs, "createAnonymous").mockImplementation(async (...args) => {
    const handle = await open(...args);
    live++;
    return handle;
  });
  vi.spyOn(fs, "write").mockImplementation(async (...args) => {
      expect(args[3].length).toBeLessThanOrEqual(16384);
      if (++writes === 3 && mode === "storage") throw new Error("Storage failed");
      return nativeWrite(...args);
    });
  vi.spyOn(fs, "release").mockImplementation(async (...args) => {try {await nativeClose(...args);} finally {live--;}});
  const chunks = (async function* () {
    try {
      yield bytes.subarray(0, 17);
      if (mode === "producer") throw new Error("Producer failed");
      if (mode === "cancel") controller.abort();
      yield bytes.subarray(17);
    } finally {closed();}
  })();
  const result = convertToOutput([{chunks}], {from, to}, {signal: controller.signal, limits: {...(from === "json" && to === "json" ? {retainedBytes: 4000000} : {}), references: (to === "latex" || to === "rtf") ? 2000000 : 1000}, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
    async write(chunk) {expect(chunk.length).toBeLessThanOrEqual(16384); if (mode === "sink") throw new Error("Sink failed");}, close, abort
  }});
  if (mode === "success") {await result; expect(close).toHaveBeenCalledOnce();}
  else {await expect(result).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"}); expect(close).not.toHaveBeenCalled();}
  expect(closed).toHaveBeenCalledOnce(); expect(live).toBe(0); expect(await readFuseDirectory(fs, "/")).toEqual([]);
  expect(abort).toHaveBeenCalledTimes(mode === "sink" ? 1 : 0);
});

it.each([0, 1, 4096])("preserves RTF acquisition error locations with inputBytes=%i", async inputBytes => {
  const bytes = new TextEncoder().encode(String.raw`{\rtf1 ` + "x".repeat(5000) + "}");
  const input = {chunks: [bytes.subarray(0, 4096), bytes.subarray(4096)], source: "/input.rtf"};
  const options = {from: "rtf", to: "json"}, limits = {inputBytes, references: 100};
  const expected = await convert([input], options, {limits}).catch(error => error);
  const fs = createMemoryFuseFileSystem();
  await expect(convertToOutput([input], options, {limits, workingFiles: {fs, directory: "/", cacheBytes: 16384}, output: {
    async write() {throw new Error("Output forbidden");}, async close() {}, async abort() {}
  }})).rejects.toMatchObject({code: expected.code, message: expected.message, location: expected.location});
  expect(await readFuseDirectory(fs, "/")).toEqual([]);
});

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({ ...await importOriginal<typeof fuse>() }));
