import type { FuseFileHandle, FuseFileSystem } from "@poe-code/safe-fs/contracts";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, type CommandContext } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

async function run(route: "stdin" | "file", options: { maxInput?: number; sourceFailure?: boolean; abort?: boolean; malformed?: boolean; failSink?: boolean } = {}) {
  const payload = 32 * 1024 * 1024, head = new Uint8Array(44), view = new DataView(head.buffer), zero = new Uint8Array(16384);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]] as const)
    head.set(new TextEncoder().encode(text), offset);
  view.setUint32(4, payload + 36, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 2, true); view.setUint32(24, 8000, true); view.setUint32(28, 32000, true);
  view.setUint16(32, 4, true); view.setUint16(34, 16, true); view.setUint32(40, payload, true);
  if (options.malformed) head.fill(0, 0, 4);
  const controller = new AbortController(), base = createMemoryFuseFileSystem();
  let closed = false, reads = 0, output = "", diagnostic = "", admitted = 0;
  async function* source() {
    try {
      reads++; yield head;
      if (options.sourceFailure) throw new Error("late read failure");
      for (let offset = 0; offset < payload; offset += zero.length) {
        if (options.abort) controller.abort(new Error("cancelled stream"));
        reads++; yield zero;
      }
    } finally { closed = true; }
  }
  if (route === "file") await writeFuseFile(base, "/input.wav", new Uint8Array());
  const sources = new Map<FuseFileHandle, AsyncGenerator<Uint8Array>>();
  const fs = new Proxy(base, { get(target, key) {
    if (key === "openSnapshot" || key === "openReadRange") return undefined;
    if (key === "fileInfo") return async (...args: Parameters<NonNullable<FuseFileSystem["fileInfo"]>>) => {
      const info = await target.fileInfo!(...args); return sources.has(args[1]) ? { ...info, seekable: false } : info;
    };
    if (key === "open") return async (...args: Parameters<FuseFileSystem["open"]>) => {
      const handle = await target.open(...args); sources.set(handle, source()); return handle;
    };
    if (key === "read") return async (...args: Parameters<FuseFileSystem["read"]>) => {
      const input = sources.get(args[1]);
      if (!input) return target.read(...args);
      const next = await input.next();
      if (next.done) return new Uint8Array();
      expect(next.value.length).toBeLessThanOrEqual(args[3]); return next.value;
    };
    if (key === "createAnonymous" || key === "write") return () => { throw new Error("spill access forbidden"); };
    if (key === "release") return async (...args: Parameters<FuseFileSystem["release"]>) => {
      const input = sources.get(args[1]); sources.delete(args[1]); await input?.return(undefined); await target.release(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  const context: CommandContext = {
    command: "ffprobe", ...createCommandArguments(["-f", "wav", "-of", "json", "-show_entries", "stream=duration,nb_frames", route === "stdin" ? "-" : "/input.wav"]),
    cwd: "/", env: {}, fs, signal: controller.signal,
    inputBudget: { maxBytes: payload + 44, check(bytes) { admitted = bytes; } },
    stdin: route === "stdin" ? source() : { [Symbol.asyncIterator]() { throw new Error("unexpected stdin"); } },
    stdout: { async write(bytes) {
      expect(closed).toBe(true);
      if (options.failSink) throw Object.assign(new Error("sink failed"), { code: "EPIPE" });
      output += new TextDecoder().decode(bytes);
    } },
    stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
  };
  const Original = globalThis.Uint8Array;
  globalThis.Uint8Array = new Proxy(Original, { construct(target, args) {
    if (typeof args[0] === "number" && args[0] > 65536) throw new Error("whole-payload allocation forbidden");
    return Reflect.construct(target, args);
  } });
  let error: unknown;
  try {
    const result = await Promise.resolve(createFfprobeCommand({ limits: options.maxInput === undefined ? {} : { maxInputBytes: options.maxInput } }).execute(context)).catch(reason => { error = reason; });
    return { result, error, closed, reads, output, diagnostic, admitted, size: payload + 44 };
  } finally { globalThis.Uint8Array = Original; }
}

for (const route of ["stdin", "file"] as const) {
  it(`streams WAV metadata from ${route} without payload storage`, async () => {
    const result = await run(route);
    expect(result.result?.exitCode, result.diagnostic).toBe(0); expect(result.closed).toBe(true);
    expect(result.admitted).toBe(result.size); expect(result.reads).toBe(2049);
    expect(JSON.parse(result.output)).toEqual({ programs: [], stream_groups: [], streams: [route === "file" ? { duration: "1048.576000" } : {}] });
  });
  it(`enforces ${route} admission limits incrementally and closes upstream`, async () => {
    const result = await run(route, { maxInput: 1024 });
    expect(result.result?.exitCode).toBe(1); expect(result.reads).toBe(2); expect(result.closed).toBe(true); expect(result.output).toBe("");
  });
  it(`preserves ${route} read failure priority and cleanup`, async () => {
    const result = await run(route, { malformed: true, sourceFailure: true });
    expect(result.diagnostic).toContain("late read failure"); expect(result.closed).toBe(true); expect(result.output).toBe("");
  });
  it(`cancels ${route} before consuming more chunks`, async () => {
    const result = await run(route, { abort: true });
    expect(result.error).toEqual(new Error("cancelled stream")); expect(result.closed).toBe(true); expect(result.reads).toBe(2);
  });
  it(`closes ${route} before publishing into a failed sink`, async () => {
    const result = await run(route, { failSink: true });
    expect(result.error).toMatchObject({ code: "EPIPE" }); expect(result.closed).toBe(true);
  });
}
