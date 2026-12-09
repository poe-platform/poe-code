import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { openRealFuseFileSystem } from "../src/fs/real/index.js";
import { openFuseFile, readFuseFileStream, writeFuseFile } from "../src/fs/fuse-runtime.js";
import { loadNativeSeekBinding } from "../src/node/native-seek.js";
import { nativeRealBinding, nativeRealStat } from "./helpers/native-real-binding.js";
import { createNodeFsBridge } from "../src/node/filesystem.js";
import { Shell } from "../../safe-bash/src/shell/shell.js";
import { createStandardCommandsWithGrep } from "../../safe-bash/src/commands/standard.js";
vi.mock("../src/node/native-seek.js", () => ({ loadNativeSeekBinding: vi.fn() }));
let binding: ReturnType<typeof nativeRealBinding>;
beforeEach(() => {
  binding = nativeRealBinding();
  const stat = nativeRealStat({ ino: 2n, mode: 0o100644, size: 7n }), data = new TextEncoder().encode("inside\n");
  binding.realLookup.mockResolvedValue({ errno: 0, fd: 11, stat });
  binding.realGetattr.mockImplementation(async fd => ({ errno: 0, stat: fd === 10 ? nativeRealStat() : stat }));
  binding.realOpen.mockResolvedValue({ errno: 0, fd: 30 });
  binding.realRead.mockImplementation(async (_fd, offset, maximum) => ({ errno: 0, bytes: data.slice(Number(offset), Number(offset) + maximum) }));
  vi.mocked(loadNativeSeekBinding).mockResolvedValue(binding);
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
async function real() { const fs = await openRealFuseFileSystem("/machine"); onTestFinished(() => fs.destroy()); return fs; }

function allocationGuard(): number[] {
  const requests: number[] = [];
  vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
    construct(target, args, newTarget) {
      const length: unknown = args[0];
      if (typeof length === "number") {
        requests.push(length);
        if (length > 1024 * 1024) throw new RangeError("review allocation guard: no large allocation performed");
      }
      return Reflect.construct(target, args, newTarget);
    },
  }));
  return requests;
}

describe("native filesystem read allocation boundaries", () => {
  it("caps a direct safe-integer read at the native 64KiB boundary", async () => {
    const fs = await real(), file = await openFuseFile(fs, "/file", { flag: "r" });
    const requests = allocationGuard();
    try {
      expect(new TextDecoder().decode(await fs.read(file.ino, file.fh, 0n, Number.MAX_SAFE_INTEGER))).toBe("inside\n");
      expect(binding.realRead).toHaveBeenCalledExactlyOnceWith(30, 0n, 65536);
      expect(requests).not.toContain(Number.MAX_SAFE_INTEGER);
    } finally { vi.unstubAllGlobals(); await file.release(); }
    expect(binding.realClose.mock.calls.filter(([fd]) => fd === 30)).toHaveLength(1);
  });

  it("caps an oversized stream chunk before native allocation", async () => {
    const fs = await real(), requests = allocationGuard();
    const iterator = readFuseFileStream(fs, "/file", { chunkSize: Number.MAX_SAFE_INTEGER });
    try {
      expect(new TextDecoder().decode((await iterator.next()).value)).toBe("inside\n");
      expect((await iterator.next()).done).toBe(true);
      expect(binding.realRead.mock.calls.map(call => call[2])).toEqual([65536, 65536]);
      expect(requests).not.toContain(Number.MAX_SAFE_INTEGER);
    } finally { vi.unstubAllGlobals(); await iterator.return(undefined); }
    expect(binding.realClose.mock.calls.filter(([fd]) => fd === 30)).toHaveLength(1);
  });

  it("caps stream allocation by the explicit endExclusive range", async () => {
    const fs = await real(), requests = allocationGuard();
    const iterator = readFuseFileStream(fs, "/file", { chunkSize: Number.MAX_SAFE_INTEGER, start: 1, endExclusive: 4 });
    try {
      expect(new TextDecoder().decode((await iterator.next()).value)).toBe("nsi");
      expect((await iterator.next()).done).toBe(true);
      expect(binding.realRead).toHaveBeenCalledExactlyOnceWith(30, 1n, 3);
      expect(requests).not.toContain(Number.MAX_SAFE_INTEGER);
    } finally { vi.unstubAllGlobals(); await iterator.return(undefined); }
  });

  it.each([-1, 1.5, Number.MAX_SAFE_INTEGER + 1, Infinity, NaN])("rejects invalid read size %s before native dispatch", async size => {
    const fs = await real(), file = await openFuseFile(fs, "/file", { flag: "r" });
    try { await expect(fs.read(file.ino, file.fh, 0n, size)).rejects.toMatchObject({ code: "EINVAL" }); expect(binding.realRead).not.toHaveBeenCalled(); }
    finally { await file.release(); }
  });

  it("rejects offset overflow and pre-abort before native allocation", async () => {
    const fs = await real(), file = await openFuseFile(fs, "/file", { flag: "r" });
    const reason = new Error("pre-abort");
    try {
      await expect(fs.read(file.ino, file.fh, 0x8000000000000000n, 1)).rejects.toMatchObject({ code: "EINVAL" });
      await expect(fs.read(file.ino, file.fh, 0n, Number.MAX_SAFE_INTEGER, { signal: AbortSignal.abort(reason) })).rejects.toBe(reason);
      expect(binding.realRead).not.toHaveBeenCalled();
    } finally { await file.release(); }
  });

  it("rejects untrusted bridge read options rather than forwarding allocation sizes", async () => {
    const bridge = createNodeFsBridge(await real()), requests = allocationGuard();
    for (const key of ["chunkSize", "maxBytes", "highWaterMark"]) await expect(Reflect.apply(bridge.readFile, bridge, ["/file", { [key]: Number.MAX_SAFE_INTEGER }])).rejects.toThrow();
    expect(binding.realRead).not.toHaveBeenCalled();
    expect(requests).not.toContain(Number.MAX_SAFE_INTEGER);
    expect("readStream" in bridge).toBe(false); expect("openReadFile" in bridge).toBe(false);
  });

  it.each([
    { script: "head -c 9007199254740991 /file", maximum: 65536, output: "inside\n" },
    { script: "cmp -n 9007199254740991 /file /equal", maximum: 4096, output: "" },
    { script: "cat < /file", maximum: 65536, output: "inside\n" },
  ])("keeps native shell reads bounded for $script", async ({ script, maximum, output }) => {
    const memory = createMemoryFuseFileSystem();
    await writeFuseFile(memory, "/file", new TextEncoder().encode("inside\n"));
    await writeFuseFile(memory, "/equal", new TextEncoder().encode("inside\n"));
    const native = memory;
    const reads = vi.spyOn(native, "read");
    const shell = new Shell({ fs: native });
    for (const definition of createStandardCommandsWithGrep({}, [])) shell.commands.register(definition);
    const requests = allocationGuard();
    try {
      const result = await shell.exec(script);
      expect(result.exitCode).toBe(0);
      expect(result.stdout).toBe(output);
      expect(result.stderr).toBe("");
      expect(reads.mock.calls.length).toBeGreaterThan(0);
      expect(Math.max(...reads.mock.calls.map(call => call[3]))).toBeLessThanOrEqual(maximum);
      expect(requests).not.toContain(Number.MAX_SAFE_INTEGER);
    } finally { vi.unstubAllGlobals(); await shell.dispose(); }
  });
});
