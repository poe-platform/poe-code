import * as fuse from "@poe-code/safe-fs/core";
import {afterEach, expect, it, vi} from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, FsError } from "@poe-code/safe-fs/core";
import {parseConversionArgs} from "./cli.js";
import {convert} from "./engine.js";
import {createPandocCommand} from "./command.js";
import {createStandalonePandocCommand} from "./safe-bash.js";

afterEach(() => vi.restoreAllMocks());

const encoder = new TextEncoder();

it("accepts a stream-only file capability and opens operands lazily", async () => {
  const signal = new AbortController().signal;
  const closed = vi.fn();
  const readStream = vi.fn(async function* (path: string, supplied: AbortSignal) {
    expect(path).toBe("document.md");
    expect(supplied).toBe(signal);
    try {yield encoder.encode("Hello "); yield encoder.encode("*world*");} finally {closed();}
  });
  const parsed = parseConversionArgs(["-f", "commonmark", "-t", "html", "document.md"], {readStream}, signal);
  expect(readStream).not.toHaveBeenCalled();
  await expect(convert(parsed.operands!, parsed.options, {signal})).resolves.toMatchObject({text: "<p>Hello <em>world</em></p>\n"});
  expect(readStream).toHaveBeenCalledOnce();
  expect(closed).toHaveBeenCalledOnce();
});

it.each(["command", "standalone"])("uses injected streams for document files, defaults, metadata and includes (%s)", async mode => {
  const fs = createMemoryFuseFileSystem();
  for (const [path, text] of Object.entries({
    "/document.md": "Hello *world*",
    "/defaults.yaml": "from: commonmark\nto: html\ninput-files: [document.md]\nmetadata-file: [meta.json]\ninclude-before-body: [before.html]\n",
    "/meta.json": '{"title":"Streamed"}',
    "/before.html": "<aside>Before</aside>"
  })) await writeFuseFile(fs, path, encoder.encode(text));
  const readFile = vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("whole-file access is forbidden"));
  const lookup = vi.spyOn(fs, "lookup");
  let output = "";
  const stderr = vi.fn(async () => {});
  const context = {
    command: "pandoc", args: ["--defaults", "defaults.yaml"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes: Uint8Array) {output += new TextDecoder().decode(bytes);}},
    stderr: {write: stderr}
  };
  const result = mode === "command"
    ? await createPandocCommand().execute(context)
    : await createStandalonePandocCommand().execute(context);
  expect(stderr).not.toHaveBeenCalled();
  expect(result).toEqual({exitCode: 0});
  expect(output).toContain("<p>Hello <em>world</em></p>");
  expect(output).toContain("<aside>Before</aside>");
  expect(readFile).not.toHaveBeenCalled();
  expect(lookup.mock.calls.map(([, name]) => new TextDecoder().decode(name))).toEqual(expect.arrayContaining(["document.md", "defaults.yaml", "meta.json", "before.html"]));
});

it("closes a remote source at the input limit without pulling its tail", async () => {
  const fs = createMemoryFuseFileSystem();
  const closed = vi.fn();
  const tail = vi.fn();
  vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("no whole-file capability"));
  await writeFuseFile(fs, "/remote.md", encoder.encode("abcdef"));
  const release = fs.release.bind(fs);
  vi.spyOn(fs, "read").mockImplementation(async (_ino, _fh, offset, size) => {
    expect(size).toBeLessThanOrEqual(65536);
    if (offset === 0n) return encoder.encode("abc");
    if (offset === 3n) return encoder.encode("def");
    tail(); return encoder.encode("never read");
  });
  vi.spyOn(fs, "release").mockImplementation(async (...args) => {closed(); await release(...args);});
  const stdout = vi.fn(async () => {});
  let error = "";
  await expect(createPandocCommand({limits: {inputBytes: 4}}).execute({
    command: "pandoc", args: ["-f", "commonmark", "-t", "html", "remote.md"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {write: stdout}, stderr: {async write(bytes) {error += new TextDecoder().decode(bytes);}}
  })).resolves.toEqual({exitCode: 7});
  expect(error).toContain("E_LIMIT");
  expect(stdout).not.toHaveBeenCalled();
  expect(tail).not.toHaveBeenCalled();
  expect(closed).toHaveBeenCalledOnce();
});

it("counts each streamed file byte once against the shell input budget", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/document.md", encoder.encode("Hello"));
  const check = vi.fn();
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "commonmark", "-t", "html", "document.md"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    inputBudget: {maxBytes: 5, check},
    stdout: {async write() {}}, stderr: {async write() {}}
  });
  expect(result).toEqual({exitCode: 0});
  expect(check.mock.calls).toEqual([[5]]);
});

it("uses the same injected stream authority for external image resources", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/document.md", encoder.encode("![pixel](pixel.svg)"));
  await writeFuseFile(fs, "/pixel.svg", encoder.encode('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>'));
  vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("no whole-file access"));
  const lookup = vi.spyOn(fs, "lookup");
  let output = "";
  const stderr = vi.fn(async () => {});
  const result = await createPandocCommand().execute({
    command: "pandoc", args: ["-f", "commonmark", "-t", "html", "--embed-resources", "document.md"],
    cwd: "/", env: {}, fs, signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: {async write(bytes) {output += new TextDecoder().decode(bytes);}}, stderr: {write: stderr}
  });
  expect(stderr).not.toHaveBeenCalled();
  expect(result).toEqual({exitCode: 0});
  expect(lookup.mock.calls.map(([, name]) => new TextDecoder().decode(name))).toEqual(expect.arrayContaining(["document.md", "pixel.svg"]));
  expect(output).toContain(`;base64,${btoa('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="1"/>')}`);
});

it("owns streamed bytes before a remote reader reuses its buffer", async () => {
  const signal = new AbortController().signal;
  const parsed = parseConversionArgs(["-f", "commonmark", "-t", "html", "document.md"], {
    readStream: async function* () {
      const bytes = encoder.encode("one");
      yield bytes;
      bytes.set(encoder.encode("two"));
      yield bytes;
    }
  }, signal);
  await expect(convert(parsed.operands!, parsed.options, {signal})).resolves.toMatchObject({text: "<p>onetwo</p>\n"});
});

it("closes a remote document stream when its next pull cancels the command", async () => {
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("cancel remote read");
  const closed = vi.fn();
  await writeFuseFile(fs, "/remote.md", encoder.encode("first"));
  const release = fs.release.bind(fs);
  vi.spyOn(fs, "read").mockImplementation(async (_ino, _fh, offset) => {
    if (offset === 0n) return encoder.encode("first");
    controller.abort(reason); throw reason;
  });
  vi.spyOn(fs, "release").mockImplementation(async (...args) => {closed(); await release(...args);});
  const stdout = vi.fn(async () => {});
  await expect(createPandocCommand().execute({
    command: "pandoc", args: ["-f", "commonmark", "-t", "html", "remote.md"],
    cwd: "/", env: {}, fs, signal: controller.signal, stdin: (async function* () {})(),
    stdout: {write: stdout}, stderr: {async write() {}}
  })).rejects.toBe(reason);
  expect(closed).toHaveBeenCalledOnce();
  expect(stdout).not.toHaveBeenCalled();
});

it.each(["command", "standalone"])("refuses unsupported native reads without a pathname fallback (%s)", async mode => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/document.md", encoder.encode("Hello"));
  const readFile = vi.spyOn(fuse, "readFuseFile").mockRejectedValue(new Error("whole-file fallback forbidden"));
  const read = vi.spyOn(fs, "read").mockRejectedValue(new FsError("ENOTSUP"));
  const stdout = vi.fn(async () => {});
  const context = {
    command: "pandoc", args: ["-f", "commonmark", "-t", "html", "document.md"], cwd: "/", env: {}, fs,
    signal: new AbortController().signal, stdin: (async function* () {})(), stdout: {write: stdout}, stderr: {async write() {}}
  };
  const result = mode === "command" ? await createPandocCommand().execute(context) : await createStandalonePandocCommand().execute(context);
  expect(result).toEqual({exitCode: 9});
  expect(read).toHaveBeenCalledOnce();
  expect(stdout).not.toHaveBeenCalled(); expect(readFile).not.toHaveBeenCalled();
});

vi.mock("@poe-code/safe-fs/core", async importOriginal => ({ ...await importOriginal<typeof fuse>() }));
