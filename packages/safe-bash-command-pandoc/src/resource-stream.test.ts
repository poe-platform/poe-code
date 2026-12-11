import * as fuse from "@poe-code/safe-fs/core";
import {afterEach, expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/core";
import {convert} from "./engine.js";
import type {ResourceFileSystem} from "./types.js";

afterEach(() => vi.restoreAllMocks());

it("spills extracted resources to caller storage and awaits bounded writes", async () => {
  const backing = createMemoryFuseFileSystem();
  const open = vi.spyOn(backing, "createAnonymous");
  let bytes = 0, largest = 0, pending = 0;
  const readFile = vi.fn(async () => {throw new Error("whole resource read forbidden");});
  const writeFile = vi.fn(async () => {throw new Error("whole resource write forbidden");});
  const fs: ResourceFileSystem = {
    async lstat(path) {
      if (path === "/") return {type: "directory"};
      if (path === "/image.bin") return {type: "file"};
      throw Object.assign(new Error("missing"), {code: "ENOENT"});
    },
    readFile, writeFile,
    async *readStream() {
      const reused = new Uint8Array(8192);
      for (let i = 0; i < 16; i++) {reused.fill(i); yield reused;}
    },
    async mkdir() {},
    async writeStream(path, chunks, options) {
      expect(path).toBe("/media/image.bin");
      expect(options?.flag).toBe("wx");
      for await (const chunk of chunks) {
        expect(pending++).toBe(0);
        largest = Math.max(largest, chunk.length);
        for (const byte of chunk) {if (byte !== Math.floor(bytes++ / 8192)) throw new Error("Borrowed bytes changed");}
        await Promise.resolve();
        pending--;
      }
    }
  };
  await convert([{bytes: new TextEncoder().encode("![image](image.bin)")}], {
    from: "commonmark", to: "html", extractMedia: "/media"
  }, {resourceFiles: fs, workingFiles: {fs: backing, directory: "/", cacheBytes: 16384}});
  expect(bytes).toBe(16 * 8192);
  expect(largest).toBeLessThanOrEqual(16384);
  expect(open).toHaveBeenCalled();
  expect(readFile).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
  expect(await readFuseDirectory(backing, "/")).toEqual([]);
});


it.each(["source", "sink", "early return", "cancel"])("cleans retained extraction storage after %s failure", async mode => {
  const backing = createMemoryFuseFileSystem();
  const closed = vi.fn();
  const controller = new AbortController();
  const open = backing.createAnonymous!.bind(backing), close = backing.release.bind(backing);
  let handles = 0;
  vi.spyOn(backing, "createAnonymous").mockImplementation(async (...args) => {const entry = await open(...args); handles++; return entry;});
  vi.spyOn(backing, "release").mockImplementation(async (...args) => {try {await close(...args);} finally {handles--;}});
  const fs: ResourceFileSystem = {
    async lstat(path) {
      if (path === "/") return {type: "directory"};
      if (path === "/image.bin") return {type: "file"};
      throw Object.assign(new Error("missing"), {code: "ENOENT"});
    },
    async *readStream() {
      try {
        const chunk = new Uint8Array(8192);
        for (let i = 0; i < 8; i++) yield chunk;
        if (mode === "source") throw new Error("Source failed");
      } finally {closed();}
    },
    async mkdir() {},
    async writeFile() {throw new Error("No whole writes");},
    async writeStream(_path, chunks) {
      if (mode === "early return") return;
      for await (const ignoredChunk of chunks) {
        if (mode === "cancel") controller.abort();
        else throw new Error("Sink failed");
      }
    }
  };
  await expect(convert([{bytes: new TextEncoder().encode("![image](image.bin)")}], {
    from: "commonmark", to: "html", extractMedia: "/media"
  }, {signal: controller.signal, resourceFiles: fs, workingFiles: {fs: backing, directory: "/", cacheBytes: 16384}})).rejects.toMatchObject({code: mode === "cancel" ? "E_CANCELLED" : "E_IO"});
  expect(closed).toHaveBeenCalledOnce();
  expect(handles).toBe(0);
  expect(await readFuseDirectory(backing, "/")).toEqual([]);
});

it("uses atomic streamed resource publication from the command", async () => {
  const {createPandocCommand} = await import("./command.js");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/document.md", new TextEncoder().encode("![image](image.bin)"));
  await writeFuseFile(fs, "/image.bin", new Uint8Array(32768).fill(73));
  const readFile = vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("Whole reads forbidden"));
  const writeFile = vi.spyOn(fuse, "writeFuseFile").mockRejectedValue(new Error("Whole writes forbidden"));
  let received = 0;
  const originalPublish = fs.publish!.bind(fs);
  const publish = vi.spyOn(fs, "publish").mockImplementation(async (parent, name, chunks, options) => originalPublish(parent, name, (async function* () {
    for await (const chunk of chunks) {
      expect(chunk.length).toBeLessThanOrEqual(16384);
      for (const byte of chunk) {if (byte !== 73) throw new Error("Invalid resource bytes");}
      received += chunk.length; yield chunk;
    }
  })(), options));
  let error = "";
  expect(await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "commonmark", "-t", "html", "--extract-media", "/media", "/document.md"],
    fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: {async write() {}},
    stderr: {async write(bytes) {error += new TextDecoder().decode(bytes);}}
  })).toEqual({exitCode: 0});
  expect(error).toBe("");
  expect(publish).toHaveBeenCalledOnce();
  expect(publish.mock.calls[0]?.[3]).toMatchObject({expected: null});
  expect(readFile).not.toHaveBeenCalled();
  expect(writeFile).not.toHaveBeenCalled();
  expect(received).toBe(32768);
});

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({ ...await importOriginal<typeof fuse>() }));
