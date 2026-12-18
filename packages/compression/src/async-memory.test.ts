import {afterEach, expect, it, vi} from "vitest";
import {RustDeflater, RustInflater} from "safe-bash-byte-codec-engine";
import {createCompressionCodec, defaultRuntime, type CodecOptions} from "./index.js";

// Recorded independent zlib fixtures for "123456789" (raw, zlib and gzip).
const fixtures = {
  "inflate-raw": "33343236313533b7b00400",
  "inflate-zlib": "789c33343236313533b7b00400091e01de",
  gunzip: "1f8b080000000000000333343236313533b7b004002639f4cb09000000"
};
const plain = new TextEncoder().encode("123456789");
const modes = ["inflate-raw", "inflate-zlib", "gunzip"] as const;
const encoded = (mode: typeof modes[number]) => new Uint8Array(Buffer.from(fixtures[mode], "hex"));

function budget(deny = 0) {
  const reason = {memory: "denied"};
  const entries: {bytes: number; release: ReturnType<typeof vi.fn>}[] = [];
  let attempts = 0;
  let live = 0;
  return {
    reason, entries,
    get live() { return live; },
    reserve(bytes: number) {
      if (++attempts === deny) throw reason;
      live += bytes;
      const release = vi.fn(() => { live -= bytes; });
      entries.push({bytes, release});
      return release;
    }
  };
}

function stream(options: CodecOptions, chunks: Uint8Array[] = [encoded("gunzip")]) {
  const controller = new AbortController();
  const {codec, CodecReader} = createCompressionCodec();
  const reader = new CodecReader((async function* () { yield* chunks; })(), controller.signal);
  const output = codec(reader, options, controller.signal)[Symbol.asyncIterator]();
  return {controller, reader, output};
}

async function drain(output: AsyncIterator<Uint8Array>) {
  const chunks: Uint8Array[] = [];
  for (;;) {
    const next = await output.next();
    if (next.done) return Buffer.concat(chunks);
    chunks.push(next.value);
  }
}

function retired(memory: ReturnType<typeof budget>) {
  expect(memory.live).toBe(0);
  for (const {release} of memory.entries) expect(release).toHaveBeenCalledTimes(1);
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

for (const mode of modes) {
  it.each([1, 2, 3])(`${mode} denies native, first and replacement slab admission (%i)`, async deny => {
    const memoryBudget = budget(deny);
    const close = vi.spyOn(RustInflater.prototype, "close");
    const push = vi.spyOn(RustInflater.prototype, "push");
    const {reader, output} = stream({mode, chunkSize: 8, memoryBudget}, [encoded(mode)]);
    try {
      if (deny === 3) {
        expect((await output.next()).value).toEqual(plain.subarray(0, 8));
        expect(memoryBudget.live).toBe(memoryBudget.entries[0]!.bytes + 8);
      }
      await expect(output.next()).rejects.toBe(memoryBudget.reason);
      if (deny < 3) expect(push).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(deny === 1 ? 0 : 1);
      retired(memoryBudget);
    } finally { await output.return?.(); await reader.close(); }
  });

  it.each(["success", "return", "abort"])(`${mode} holds native and yielded storage through %s`, async ending => {
    const memoryBudget = budget();
    const close = vi.spyOn(RustInflater.prototype, "close");
    const {reader, output, controller} = stream({mode, chunkSize: 8, memoryBudget}, [encoded(mode)]);
    try {
      const first = await output.next();
      expect(first.value).toEqual(plain.subarray(0, 8));
      const native = memoryBudget.entries[0]!;
      expect(native.bytes).toBeGreaterThan(0);
      expect(memoryBudget.entries.map(entry => entry.bytes)).toEqual([native.bytes, 8]);
      expect(memoryBudget.live).toBe(native.bytes + 8);
      expect(close).not.toHaveBeenCalled();
      if (ending === "success") {
        expect((await output.next()).value).toEqual(plain.subarray(8));
        expect(memoryBudget.live).toBe(native.bytes + 8);
        expect((await output.next()).done).toBe(true);
      } else if (ending === "return") await output.return?.();
      else {
        const reason = {abort: true};
        controller.abort(reason);
        await expect(output.next()).rejects.toBe(reason);
      }
      expect(first.value).toEqual(plain.subarray(0, 8));
      expect(close).toHaveBeenCalledTimes(1);
      retired(memoryBudget);
    } finally { await output.return?.(); await reader.close(); }
  });

  it.each([1, 2])(`${mode} releases admission when slab allocation %i fails`, async failAt => {
    const memoryBudget = budget();
    const close = vi.spyOn(RustInflater.prototype, "close");
    const {reader, output} = stream({mode, chunkSize: 8, memoryBudget}, [encoded(mode)]);
    const reason = new RangeError("allocation failed");
    let allocations = 0;
    vi.stubGlobal("Uint8Array", new Proxy(Uint8Array, {
      construct(target, args) {
        if (args[0] === 8 && ++allocations === failAt) throw reason;
        return Reflect.construct(target, args);
      }
    }));
    try {
      if (failAt === 2) await output.next();
      await expect(output.next()).rejects.toBe(reason);
      expect(close).toHaveBeenCalledTimes(1);
      retired(memoryBudget);
    } finally { vi.unstubAllGlobals(); await output.return?.(); await reader.close(); }
  });
}

it.each(["resume", "return", "source failure"])("charges a partial slab while input is pending: %s", async ending => {
  const memoryBudget = budget();
  const close = vi.spyOn(RustInflater.prototype, "close");
  const signal = new AbortController().signal;
  const {codec} = createCompressionCodec({...defaultRuntime, async yieldTurn() {}});
  const bytes = encoded("inflate-raw");
  let resolve!: (bytes: Uint8Array) => void;
  let reject!: (reason: unknown) => void;
  const pending = new Promise<Uint8Array>((yes, no) => { resolve = yes; reject = no; });
  const chunk = vi.fn().mockResolvedValueOnce(bytes.subarray(0, 5)).mockReturnValueOnce(pending);
  const output = codec({chunk, restore() {}}, {mode: "inflate-raw", chunkSize: 8, memoryBudget}, signal)[Symbol.asyncIterator]();
  try {
    expect((await output.next()).value).toEqual(plain.subarray(0, 4));
    const native = memoryBudget.entries[0]!.bytes;
    expect(memoryBudget.live).toBe(native + 8);
    expect(memoryBudget.entries).toHaveLength(2);
    expect(chunk).toHaveBeenCalledTimes(2);
    if (ending === "return") {
      await output.return?.();
      resolve(bytes.subarray(5));
    } else if (ending === "source failure") {
      const reason = {source: "failed"};
      const next = output.next();
      reject(reason);
      await expect(next).rejects.toBe(reason);
    } else {
      resolve(bytes.subarray(5));
      expect(await drain(output)).toEqual(Buffer.from(plain.subarray(4)));
    }
    expect(close).toHaveBeenCalledTimes(1);
    retired(memoryBudget);
  } finally { resolve(bytes.subarray(5)); await output.return?.(); }
});

it.each(["source", "malformed", "truncated", "member"])("releases live storage after %s failure", async failure => {
  const memoryBudget = budget();
  const close = vi.spyOn(RustInflater.prototype, "close");
  const reason = {failure};
  const bytes = encoded("gunzip");
  let members = 0;
  const {codec, CodecReader} = createCompressionCodec();
  const signal = new AbortController().signal;
  const reader = new CodecReader((async function* () {
    if (failure === "source") throw reason;
    yield failure === "malformed" ? Uint8Array.of(255, 255) : failure === "truncated" ? bytes.subarray(0, -1) : bytes;
    if (failure === "member") yield bytes;
  })(), signal);
  const output = codec(reader, {mode: "gunzip", chunkSize: 8, memoryBudget,
    onMember() { if (++members === 2) throw reason; }
  }, signal)[Symbol.asyncIterator]();
  try {
    if (failure === "source" || failure === "member") await expect(drain(output)).rejects.toBe(reason);
    else await expect(drain(output)).rejects.toThrow();
    expect(close).toHaveBeenCalledTimes(1);
    retired(memoryBudget);
  } finally { await output.return?.(); await reader.close(); }
});

it.each(["gzip", "deflate-raw", "deflate-zlib"] as const)("%s charges only output slabs with backpressure", async mode => {
  const memoryBudget = budget();
  const close = vi.spyOn(RustDeflater.prototype, "close");
  const push = vi.spyOn(RustDeflater.prototype, "push");
  const {reader, output} = stream({mode, chunkSize: 8, memoryBudget}, [plain]);
  try {
    expect((await output.next()).value).toHaveLength(8);
    expect(memoryBudget.live).toBe(8);
    expect(memoryBudget.entries.map(entry => entry.bytes)).toEqual([8]);
    const calls = push.mock.calls.length;
    await Promise.resolve();
    expect(push).toHaveBeenCalledTimes(calls);
    await drain(output);
    expect(memoryBudget.entries.every(entry => entry.bytes === 8)).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    retired(memoryBudget);
  } finally { await output.return?.(); await reader.close(); }
});

it.each(["first admission", "replacement admission", "return", "abort"])("encoding releases slabs on %s", async ending => {
  const memoryBudget = budget(ending === "first admission" ? 1 : ending === "replacement admission" ? 2 : 0);
  const close = vi.spyOn(RustDeflater.prototype, "close");
  const {reader, output, controller} = stream({mode: "gzip", chunkSize: 8, memoryBudget}, [plain]);
  try {
    if (ending !== "first admission") {
      await output.next();
      expect(memoryBudget.live).toBe(8);
    }
    if (ending === "return") await output.return?.();
    else if (ending === "abort") {
      controller.abort(memoryBudget.reason);
      await expect(output.next()).rejects.toBe(memoryBudget.reason);
    } else await expect(output.next()).rejects.toBe(memoryBudget.reason);
    expect(close).toHaveBeenCalledTimes(1);
    retired(memoryBudget);
  } finally { await output.return?.(); await reader.close(); }
});

it.each(["members", "terminal", "singleMember"])("keeps gzip %s framing with memory admission", async policy => {
  const memoryBudget = budget();
  const onMember = vi.fn();
  const member = encoded("gunzip");
  const {reader, output} = stream({mode: "gunzip", chunkSize: 8, memoryBudget, onMember,
    padding: policy === "members" ? "members" : "terminal", singleMember: policy === "singleMember"
  }, [member, Uint8Array.of(0, 0), member, Uint8Array.of(0)]);
  try {
    if (policy === "singleMember") await expect(drain(output)).rejects.toThrow("trailing data");
    else expect(await drain(output)).toEqual(Buffer.from(policy === "members" ? "123456789123456789" : "123456789"));
    expect(onMember).toHaveBeenCalledTimes(policy === "members" ? 2 : 1);
    retired(memoryBudget);
  } finally { await output.return?.(); await reader.close(); }
});

it.each(["inflate-raw", "inflate-zlib"] as const)("restores %s trailing bytes with memory admission", async mode => {
  const memoryBudget = budget();
  const bytes = Uint8Array.from([...encoded(mode), 0, 255, 42]);
  const {reader, output} = stream({mode, chunkSize: 8, memoryBudget}, [bytes]);
  try {
    expect(await drain(output)).toEqual(Buffer.from(plain));
    retired(memoryBudget);
    expect(await reader.chunk()).toEqual(Uint8Array.of(0, 255, 42));
  } finally { await output.return?.(); await reader.close(); }
});

it.each(["calls", "bytes"])("preserves bounded backend steps and task turns after 64 %s", async bound => {
  const memoryBudget = budget();
  let calls = 0;
  const turns: number[] = [];
  vi.spyOn(RustInflater.prototype, "push").mockImplementation((input, output) => {
    calls++;
    expect(input.length).toBeLessThanOrEqual(64 * 1024);
    expect(output.length).toBe(64 * 1024);
    return {read: bound === "calls" ? Math.min(1, input.length) : input.length,
      written: 0, status: input.length ? 0 : 1, message: ""};
  });
  const {codec} = createCompressionCodec({...defaultRuntime, async yieldTurn() { turns.push(calls); }});
  const input = {chunk: vi.fn().mockResolvedValueOnce(new Uint8Array(bound === "calls" ? 65 : 128 * 1024)).mockResolvedValue(undefined), restore() {}};
  const output = codec(input, {mode: "inflate-raw", chunkSize: 128 * 1024, memoryBudget}, new AbortController().signal)[Symbol.asyncIterator]();
  expect(await drain(output)).toHaveLength(0);
  expect(turns).toEqual(bound === "calls" ? [64] : [1, 2]);
  retired(memoryBudget);
});
