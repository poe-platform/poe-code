import { afterAll, expect, it, vi } from "vitest";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments } from "safe-bash-contracts/command";
import { createFfprobeCommand } from "./media.js";

// Keep spill and cleanup coverage independent of the production cache budget.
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

async function run(mode = "success") {
  const base = createMemoryFuseFileSystem(), head = new Uint8Array(44), size = 4 * 1024 * 1024 + 44, view = new DataView(head.buffer);
  for (const [offset, text] of [[0, "RIFF"], [8, "WAVE"], [12, "fmt "], [36, "data"]] as const) head.set(new TextEncoder().encode(text), offset);
  view.setUint32(4, size - 8, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true); view.setUint32(28, 16000, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true); view.setUint32(40, size - 44, true);
  await writeFuseFile(base, "/input.wav", head);
  const controller = new AbortController(); let opened = 0, closed = 0, inputClosed = 0, largest = 0, transfers = 0, output = "", diagnostic = "";
  const core = base, inputs = new Set<Awaited<ReturnType<typeof core.open>>>(), scratch = new Set<Awaited<ReturnType<typeof core.open>>>();
  const fs = new Proxy(core, { get(target, key) {
    if (key === "open") return async (...args: Parameters<typeof core.open>) => { const handle = await target.open(...args); inputs.add(handle); return handle; };
    if (key === "getattr") return async (...args: Parameters<typeof core.getattr>) => {
      const attr = await target.getattr(...args); return inputs.has(args[1]!) ? { ...attr, size: BigInt(size) } : attr;
    };
    if (key === "read") return async (...args: Parameters<typeof core.read>) => {
      if (inputs.has(args[1])) { expect(Number(args[2]) + args[3]).toBeLessThanOrEqual(44); return head.slice(Number(args[2]), Number(args[2]) + args[3]); }
      return target.read(...args);
    };
    if (key === "createAnonymous") return async (...args: Parameters<NonNullable<typeof core.createAnonymous>>) => {
      const entry = await target.createAnonymous!(...args); scratch.add(entry.fh); opened++; return entry;
    };
    if (key === "write") return async (...args: Parameters<NonNullable<typeof core.write>>) => {
      transfers++; expect(args[3].length).toBeLessThanOrEqual(16384);
      if (mode === "backing") throw new Error("backing failed");
      if (mode === "cancel") controller.abort(new Error("cancelled records"));
      return target.write!(...args);
    };
    if (key === "release") return async (...args: Parameters<typeof core.release>) => {
      if (inputs.delete(args[1])) inputClosed++; if (scratch.delete(args[1])) closed++; return target.release(...args);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  } });
  let thrown: unknown;
  const result = await Promise.resolve(createFfprobeCommand({ limits: { maxInputBytes: size, maxOutputBytes: mode === "limit" ? 100000 : 8000000 } }).execute({
    command: "ffprobe", ...createCommandArguments(["-f", "wav", "-of", "json", "-show_packets", "-show_frames", "/input.wav"]),
    cwd: "/", env: {}, fs, signal: controller.signal, stdin: { async *[Symbol.asyncIterator]() {} },
    stdout: { async write(bytes) {
      expect(inputClosed).toBe(1); largest = Math.max(largest, bytes.length);
      if (mode === "sink") throw Object.assign(new Error("pipe failed"), { code: "EPIPE" });
      output += new TextDecoder().decode(bytes);
    } }, stderr: { async write(bytes) { diagnostic += new TextDecoder().decode(bytes); } }
  })).catch(error => { thrown = error; });
  return { result, thrown, opened, closed, inputClosed, largest, transfers, output, diagnostic, remaining: (await readFuseDirectory(base, "/")).map(entry => new TextDecoder().decode(entry.name)) };
}

it("stages lazy packet/frame JSON in caller backing and writes bounded chunks", async () => {
  const result = await run(); expect(result.result?.exitCode, result.diagnostic).toBe(0);
  expect(result.opened).toBe(1); expect(result.closed).toBe(1); expect(result.transfers).toBeGreaterThan(4);
  expect(result.largest).toBeLessThanOrEqual(16384); expect(result.remaining).toEqual(["input.wav"]);
  const rows = JSON.parse(result.output).packets_and_frames;
  const parsed = { packets: rows.filter((row: { type: string }) => row.type === "packet"), frames: rows.filter((row: { type: string }) => row.type === "frame") }; expect(parsed.packets).toHaveLength(4096); expect(parsed.frames).toHaveLength(4096);
  expect(parsed.packets.at(-1)).toMatchObject({ pts: 2096640, size: "1024" }); expect(parsed.frames.at(-1).nb_samples).toBe(512);
});
for (const mode of ["limit", "backing", "cancel", "sink"]) it(`cleans record staging after ${mode} failure`, async () => {
  const result = await run(mode); expect(result.opened).toBe(1); expect(result.closed).toBe(1); expect(result.remaining).toEqual(["input.wav"]);
  expect(result.output).toBe("");
  if (mode === "cancel") expect(result.thrown).toEqual(new Error("cancelled records"));
  else if (mode === "sink") expect(result.thrown).toMatchObject({ code: "EPIPE" });
  else { expect(result.result?.exitCode).toBe(1); expect(result.diagnostic).toContain(mode === "limit" ? "maxOutputBytes" : "backing failed"); }
});
