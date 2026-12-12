import { FsError, type FuseFileHandle, type FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { afterAll, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { encodeWav } from "@poe-code/audio-ast";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand, evalSyncFfprobe } from "./media.js";

// Exercise spill failures with a small explicit storage budget, independently
// of the shared production default.
vi.hoisted(() => vi.resetModules());
afterAll(() => {
  vi.doUnmock("@poe-code/safe-fs/storage");
  vi.resetModules();
});

vi.mock("@poe-code/safe-fs/storage", async importOriginal => {
  const actual = await importOriginal<typeof import("@poe-code/safe-fs/storage")>();
  return { ...actual, PagedStorage: class extends actual.PagedStorage {
    constructor(context: ConstructorParameters<typeof actual.PagedStorage>[0], pages = 4) {
      super(context, pages);
    }
  } };
});

async function run(route: "file" | "stdin", mode = "success", extra: string[] = []) {
  const bytes = encodeWav({ sampleRate: 8000, channels: [new Float64Array(extra.includes("-show_frames") ? 24576 : 32768)] }, { tags: { title: "streamed title" } });
  if (mode === "fallback") new DataView(bytes.buffer).setUint16(32, 7, true);
  const args = ["-of", "json", "-show_streams", "-show_format", ...extra, route === "stdin" ? "-" : "/input.wav"];
  const expected = evalSyncFfprobe(route === "stdin" ? bytes : undefined, args, () => bytes);
  const base = createMemoryFuseFileSystem(), controller = new AbortController();
  let inputOpened = 0, inputClosed = 0;
  let reads = 0, sourceClosed = false, opened = 0, closed = 0, output = "", diagnostic = "", admitted = 0;
  async function* source() {
    const borrowed = new Uint8Array(8192);
    try {
      // Exercise a signature split across the first several chunks.
      for (let offset = 0; offset < bytes.length;) {
        const length = Math.min(offset < 12 ? 3 : borrowed.length, bytes.length - offset);
        borrowed.set(bytes.subarray(offset, offset + length)); offset += length; reads++;
        if (mode === "source" && reads === 10) throw new Error("source failed");
        if (mode === "cancel" && reads === 10) controller.abort(new Error("cancelled input"));
        yield borrowed.subarray(0, length);
      }
    } finally { sourceClosed = true; }
  }
  if (route === "file") await writeFuseFile(base, "/input.wav", new Uint8Array());
  const sources = new Map<FuseFileHandle, AsyncGenerator<Uint8Array>>();
  const scratch = new Set<FuseFileHandle>();
  const fs = new Proxy(base, { get(target, key) {
    // This fixture models a live stream, without snapshot or range handles.
    if (key === "openSnapshot" || key === "openReadRange") return undefined;
    if (key === "fileInfo") return async (...args: Parameters<NonNullable<FuseFileSystem["fileInfo"]>>) => {
      if (sources.has(args[1])) {
        if (mode === "info-other") throw new FsError("EACCES", { message: "file info denied" });
        if (mode === "info-cancel") controller.abort(new Error("cancelled capability"));
        if (mode.startsWith("info-")) throw new FsError("ENOTSUP");
      }
      const info = await target.fileInfo!(...args); return sources.has(args[1]) ? { ...info, seekable: false } : info;
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
      if (mode.startsWith("info-")) expect(inputClosed).toBe(inputOpened);
      const handle = await target.open(...args); inputOpened++; sources.set(handle, source()); return handle;
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      const input = sources.get(args[1]);
      if (!input) return target.read(...args);
      const next = await input.next();
      if (next.done) return new Uint8Array();
      expect(next.value.length).toBeLessThanOrEqual(args[3]); return next.value;
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<FuseFileSystem["createAnonymous"]>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    };
    if (key === "write") return async (...args: Parameters<NonNullable<FuseFileSystem["write"]>>) => {
      if (mode === "backing") throw new Error("backing failed"); return target.write!(...args);
    };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      const input = sources.get(args[1]); sources.delete(args[1]); await input?.return(undefined); await target.release(...args);
      if (input) { inputClosed++; if (mode === "info-close") throw new Error("input close failed"); }
      if (scratch.delete(args[1])) { closed++; if (mode === "close") throw new Error("close failed"); }
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  let error: unknown;
  const result = await Promise.resolve(createFfprobeCommand({ limits: { maxInputBytes: mode === "tiny-limit" ? 5 : mode === "limit" ? 40000 : bytes.length } }).execute({
    command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs, signal: controller.signal,
    inputBudget: { maxBytes: bytes.length, check(size) { admitted = size; } },
    stdin: route === "stdin" ? source() : { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(chunk) { expect(sourceClosed).toBe(true); expect(opened).toBe(closed); if (mode === "sink") throw Object.assign(new Error("sink failed"), { code: "EPIPE" }); output += new TextDecoder().decode(chunk); } },
    stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  })).catch(reason => { error = reason; });
  return { result, error, reads, inputOpened, inputClosed, sourceClosed, opened, closed, output, diagnostic, admitted, expected, size: bytes.length, remaining: (await readFuseDirectory(base, "/")).filter(entry => new TextDecoder().decode(entry.name) !== "input.wav") };
}
for (const route of ["stdin", "file"] as const) {
  for (const mode of ["success", "fallback"]) it(`stages automatic WAV ${route} input with ${mode} schema`, async () => {
    const r = await run(route, mode); expect(r.result?.exitCode, r.diagnostic).toBe(0); expect(r.output).toBe(r.expected);
    expect(r.opened).toBe(1); expect(r.closed).toBe(1); expect(r.sourceClosed).toBe(true); expect(r.remaining).toEqual([]); expect(r.admitted).toBe(r.size);
  });
  for (const mode of ["source", "cancel", "backing", "close", "limit", "sink"]) it(`cleans automatic ${route} input on ${mode} failure`, async () => {
    const r = await run(route, mode); expect(r.output).toBe(""); expect(r.sourceClosed).toBe(true); expect(r.opened).toBe(r.closed); expect(r.remaining).toEqual([]);
    if (mode === "cancel") expect(r.error).toEqual(new Error("cancelled input"));
    else if (mode === "sink") expect(r.error).toMatchObject({ code: "EPIPE" });
    else { expect(r.result?.exitCode).toBe(1); expect(r.diagnostic).toContain(mode === "limit" ? "maxInputBytes" : mode + " failed"); }
  });
}

it("checks the input budget before reading beyond a split signature", async () => {
  const r = await run("stdin", "tiny-limit");
  expect(r.result?.exitCode).toBe(1); expect(r.reads).toBe(2); expect(r.sourceClosed).toBe(true); expect(r.opened).toBe(0);
});

it.each([{ extra: [] }, { extra: ["-show_packets"] }, { extra: ["-of", "json=c=1"] }])("preserves a non-WAV stdin probe after signature replay: $extra", async ({ extra }) => {
  const bytes = new Uint8Array(42); bytes.set([102, 76, 97, 67, 128, 0, 0, 34]);
  const view = new DataView(bytes.buffer); view.setUint16(8, 16); view.setUint16(10, 16);
  view.setBigUint64(18, (8000n << 44n) | (15n << 36n) | 8n);
  const args = ["-of", "json", "-show_streams", "-show_format", ...extra, "-"];
  const expected = evalSyncFfprobe(bytes, args); expect(expected).toBeTypeOf("string");
  let output = "", diagnostic = "", closed = false;
  const checks: number[] = [];
  async function* source() { const borrowed = new Uint8Array(3); try {
    for (let offset = 0; offset < bytes.length; offset += 3) { borrowed.set(bytes.subarray(offset, offset + 3)); yield borrowed; }
  } finally { closed = true; } }
  const result = await createFfprobeCommand().execute({ command: "ffprobe", ...createCommandArguments(args), cwd: "/", env: {}, fs:createMemoryFuseFileSystem(), signal: new AbortController().signal,
    inputBudget: { maxBytes: bytes.length, check(total) { checks.push(total); } }, stdin: source(),
    stdout: { async write(chunk) { expect(closed).toBe(true); output += new TextDecoder().decode(chunk); } }, stderr: { async write(chunk) { diagnostic += new TextDecoder().decode(chunk); } }
  });
  expect(result.exitCode, diagnostic).toBe(0); expect(output).toBe(expected);
  expect(checks).toEqual(Array.from({ length: 14 }, (_, i) => (i + 1) * 3));
});

for (const route of ["stdin", "file"] as const) {
  for (const extra of [["-show_packets", "-show_frames"], ["-count_packets", "-count_frames"], ["-of", "json=c=1"], ["-show_chapters", "-show_programs"]]) {
    it(`streams automatic media-only WAV ${route}: ${extra.join(" ")}`, async () => {
      const r = await run(route, "success", extra);
      expect(r.expected).toBeTypeOf("string");
      expect(r.result?.exitCode, r.diagnostic).toBe(0); expect(r.output).toBe(r.expected);
      expect(r.sourceClosed).toBe(true); expect(r.admitted).toBe(r.size);
      // This small result needs no spill; streaming media headers need no input backing.
      expect(r.opened).toBe(0); expect(r.remaining).toEqual([]);
    });
  }
}

for (const route of ["stdin", "file"] as const) {
  for (const mode of ["source", "cancel", "limit", "sink"]) it(`cleans automatic media-only ${route} on ${mode}`, async () => {
    const r = await run(route, mode, ["-show_packets", "-show_frames"]);
    expect(r.output).toBe(""); expect(r.sourceClosed).toBe(true); expect(r.opened).toBe(0); expect(r.remaining).toEqual([]);
    if (mode === "cancel") expect(r.error).toEqual(new Error("cancelled input"));
    else if (mode === "sink") expect(r.error).toMatchObject({ code: "EPIPE" });
    else { expect(r.result?.exitCode).toBe(1); expect(r.diagnostic).toContain(mode === "limit" ? "maxInputBytes" : "source failed"); }
  });
}

for (const extra of [[], ["-show_packets", "-show_frames"]]) it(`replays native input when fileInfo refuses seekability: ${extra.join(" ")}`, async () => {
  const r = await run("file", "info-unsupported", extra);
  expect(r.result?.exitCode, r.diagnostic).toBe(0); expect(r.output).toBe(r.expected);
  expect(r.inputOpened).toBe(2); expect(r.inputClosed).toBe(2);
  expect(r.sourceClosed).toBe(true); expect(r.opened).toBe(r.closed); expect(r.remaining).toEqual([]); expect(r.admitted).toBe(r.size);
});
for (const mode of ["info-other", "info-cancel", "info-close"]) it(`preserves native capability failure without replay: ${mode}`, async () => {
  const r = await run("file", mode);
  expect(r.inputOpened).toBe(1); expect(r.inputClosed).toBe(1); expect(r.reads).toBe(0);
  expect(r.output).toBe(""); expect(r.opened).toBe(0); expect(r.remaining).toEqual([]);
  if (mode === "info-cancel") expect(r.error).toEqual(new Error("cancelled capability"));
  else { expect(r.result?.exitCode).toBe(1); expect(r.diagnostic).toContain(mode === "info-other" ? "file info denied" : "input close failed"); }
});
