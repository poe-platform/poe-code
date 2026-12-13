import { expect, it } from "vitest";
import { CosByteLexer, CosRangeLexer } from "./lexer.js";

it.each(["literal", "hex", "recovery"])(
  "decodes a growing %s token into caller backing with fixed scratch",
  async (mode) => {
    const text =
      mode === "hex"
        ? "<" + "41 4a 0 ".repeat(2048) + "f>"
        : mode === "recovery"
          ? "((" + "a\\101\\\r\nb\r\n".repeat(2048) + ")\n/Next 123 >>"
          : "(" + "a\\101\\\r\nb\r\n".repeat(2048) + ")";
    const input = new TextEncoder().encode(text),
      native = new CosByteLexer(input).nextToken()!;
    const data = new Uint8Array(input.length + 32);
    let end = 17,
      admitted = 0,
      largest = 0;
    const storage = {
      allocate(n: number) {
        const at = end;
        end += n;
        return at;
      },
      async read(at: number, n: number) {
        return data.subarray(at, at + n);
      },
      async write(at: number, bytes: Uint8Array) {
        largest = Math.max(largest, bytes.length);
        data.set(bytes, at);
      }
    };
    const lexer = new CosRangeLexer(
      {
        size: input.length,
        chunkBytes: 128,
        async read(at, n) {
          expect(n).toBeLessThanOrEqual(128);
          return input.subarray(at, at + n);
        }
      },
      {
        stringStorage: storage,
        maxTokenBytes: Infinity,
        onTokenAllocation(n) {
          admitted += n;
          if (admitted > 32768) throw Error("whole string scratch");
        }
      }
    );
    const actual = await lexer.nextToken();
    expect(actual?.kind).toBe(native.kind);
    expect(actual?.span).toEqual(native.span);
    if (!actual || !("bytes" in actual) || !("bytes" in native))
      throw Error("Expected string tokens");
    expect(actual.bytes).toHaveLength(0);
    expect(actual.storedBytes).toBeDefined();
    const backed = actual.storedBytes!;
    expect(data.subarray(backed.position, backed.position + backed.byteLength)).toEqual(
      native.bytes
    );
    expect(backed.storage).toBe(storage);
    expect(largest).toBeLessThanOrEqual(4096);
    expect(admitted).toBeLessThanOrEqual(32768);
    expect(lexer.offset).toBe(native.span.end);
  }
);

it("keeps token ownership through the measuring/replay boundary", async () => {
  const input = new TextEncoder().encode("(first) (second)");
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  let entered!: () => void;
  const writing = new Promise<void>((resolve) => {
    entered = resolve;
  });
  let allocationMutationRejected = false;
  const storage = {
    allocate() {
      try {
        lexer.offset = 0;
      } catch {
        allocationMutationRejected = true;
      }
      return 0;
    },
    async read() {
      return new Uint8Array();
    },
    async write() {
      entered();
      await waiting;
    }
  };
  const lexer = new CosRangeLexer(
    {
      size: input.length,
      chunkBytes: 128,
      async read(at, n) {
        return input.subarray(at, at + n);
      }
    },
    { stringStorage: storage }
  );
  const first = lexer.nextToken();
  // This continuation runs between the measuring and replay passes.
  const second = lexer.nextToken();
  await expect(second).rejects.toThrow("operation is pending");
  await writing;
  expect(() => {
    lexer.offset = 0;
  }).toThrow("operation is pending");
  await expect(lexer.skipWhitespaceAndComments()).rejects.toThrow("operation is pending");
  release();
  await first;
  expect(allocationMutationRejected).toBe(true);
});

it.each(["abort", "failure"])("preserves final backing-write %s", async (mode) => {
  const input = new TextEncoder().encode("(payload)");
  const controller = new AbortController(),
    failure = new Error("backing unavailable");
  const storage = {
    allocate() {
      return 0;
    },
    async read() {
      return new Uint8Array();
    },
    async write() {
      if (mode === "abort") controller.abort(failure);
      else throw failure;
    }
  };
  const lexer = new CosRangeLexer(
    {
      size: input.length,
      chunkBytes: 128,
      async read(at, n) {
        return input.subarray(at, at + n);
      }
    },
    { stringStorage: storage, signal: controller.signal }
  );
  await expect(lexer.nextToken()).rejects.toBe(failure);
});

it("replays resident string tokens without refetching their checked source window", async () => {
  const input = new TextEncoder().encode("(first) <7365636f6e64> (third)");
  let reads = 0, end = 0;
  const data = new Uint8Array(input.length);
  const storage = {
    allocate(length: number) { const at = end; end += length; return at; },
    async read(at: number, length: number) { return data.slice(at, at + length); },
    async write(at: number, bytes: Uint8Array) { data.set(bytes, at); }
  };
  const lexer = new CosRangeLexer({ size: input.length, chunkBytes: 64,
    async read(at, length) { reads++; return input.slice(at, at + length); }
  }, { stringStorage: storage });
  for (const text of ["first", "second", "third"]) {
    const token = await lexer.nextToken();
    if (!token || !("storedBytes" in token) || !token.storedBytes) throw new Error("Expected stored string");
    expect(new TextDecoder().decode(await storage.read(token.storedBytes.position, token.storedBytes.byteLength))).toBe(text);
  }
  expect(reads).toBe(1);
});

it.each(["literal", "hex", "recovery"])("decodes small retained %s strings in one source pass", async mode => {
  const text = mode === "hex" ? "<" + "41 4a 0 ".repeat(32) + "f>"
    : mode === "recovery" ? "((" + "a\\101\\\r\nb\r\n".repeat(32) + ")\n/Next 123 >>"
    : "(" + "a\\101\\\r\nb\r\n".repeat(32) + ")";
  const input = new TextEncoder().encode(text), expected = new CosByteLexer(input).nextToken()!;
  const scratch = new Uint8Array(16), data = new Uint8Array(input.length);
  let reads = 0, written = 0, admitted = 0;
  const storage = {
    allocate(length: number) { expect(length).toBeLessThanOrEqual(4096); return 0; },
    async read(at: number, length: number) { return data.subarray(at, at + length); },
    async write(at: number, bytes: Uint8Array) { written++; data.set(bytes, at); }
  };
  const lexer = new CosRangeLexer({ size: input.length, chunkBytes: scratch.length,
    async read(at, length) {
      reads++;
      scratch.fill(0); scratch.set(input.subarray(at, at + length));
      return scratch.subarray(0, length);
    }
  }, { stringStorage: storage, onTokenAllocation(bytes) { admitted += bytes; } });
  const token = await lexer.nextToken();
  if (!token || !("storedBytes" in token) || !token.storedBytes || !("bytes" in expected)) throw Error("Expected string");
  expect(token.span).toEqual(expected.span);
  expect(token.bytes).toHaveLength(0);
  expect(token.storedBytes.byteLength).toBe(expected.bytes.length);
  expect(data.subarray(0, expected.bytes.length)).toEqual(expected.bytes);
  expect(reads).toBe(Math.ceil(input.length / scratch.length));
  expect(written).toBe(1);
  expect(admitted).toBe(16384);
});

it.each([0, 4095, 4096, 4097, 8193])("preserves strings at the decoded scratch boundary (%i bytes)", async length => {
  const input = new TextEncoder().encode("(" + "\\141".repeat(length) + ") (next)");
  const data = new Uint8Array(length + 4);
  let end = 0;
  const writes: number[] = [];
  const storage = {
    allocate(size: number) { const at = end; end += size; return at; },
    async read(at: number, size: number) { return data.subarray(at, at + size); },
    async write(at: number, bytes: Uint8Array) { writes.push(bytes.length); data.set(bytes, at); }
  };
  const lexer = new CosRangeLexer({ size: input.length, chunkBytes: 127,
    async read(at, size) { return input.subarray(at, at + size); }
  }, { stringStorage: storage });
  for (const size of [length, 4]) {
    const token = await lexer.nextToken();
    expect(token).toMatchObject({ kind: "string", bytes: new Uint8Array(), byteLength: size,
      storedBytes: { byteLength: size } });
  }
  expect(data.subarray(0, length)).toEqual(new Uint8Array(length).fill(97));
  expect(new TextDecoder().decode(data.subarray(length))).toBe("next");
  expect(writes.every(size => size <= 4096)).toBe(true);
  expect(await lexer.nextToken()).toBeUndefined();
});

it("retains a recovered prefix when the malformed string exceeds scratch", async () => {
  const input = new TextEncoder().encode("((prefix)\n/Next (" + "x".repeat(5000));
  const expected = new CosByteLexer(input).nextToken()!;
  const data = new Uint8Array(input.length);
  const storage = {
    allocate() { return 0; },
    async read(at: number, size: number) { return data.subarray(at, at + size); },
    async write(at: number, bytes: Uint8Array) { data.set(bytes, at); }
  };
  const lexer = new CosRangeLexer({ size: input.length, chunkBytes: 128,
    async read(at, size) { return input.subarray(at, at + size); }
  }, { stringStorage: storage });
  const token = await lexer.nextToken();
  if (!token || !("storedBytes" in token) || !token.storedBytes || !("bytes" in expected)) throw Error("Expected string");
  expect(token.span).toEqual(expected.span);
  expect(data.subarray(0, token.storedBytes.byteLength)).toEqual(expected.bytes);
  expect(await lexer.nextToken()).toMatchObject({ kind: "name", decoded: "Next" });
});


it("does not publish a decoded prefix when allocation cancels the token", async () => {
  const input = new TextEncoder().encode("(payload)");
  const controller = new AbortController(), reason = new Error("allocation cancelled");
  let writes = 0;
  const lexer = new CosRangeLexer({ size: input.length, chunkBytes: 128,
    async read(at, size) { return input.subarray(at, at + size); }
  }, { signal: controller.signal, stringStorage: {
    allocate() { controller.abort(reason); return 0; },
    async read() { return new Uint8Array(); },
    async write() { writes++; }
  } });
  await expect(lexer.nextToken()).rejects.toBe(reason);
  expect(writes).toBe(0);
});
