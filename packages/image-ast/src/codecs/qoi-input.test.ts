import { expect, it, vi } from "vitest";
import { RustQoiDecoder } from "safe-bash-byte-codec-engine";
import { decodeQoiImage, decodeQoiToStorage, readQoiMetadata } from "./qoi-input.js";

const fixture = (ops: string, width = 1) => {
  const bytes = Buffer.from(`716f696600000001000000010400${ops}0000000000000001`, "hex");
  bytes.writeUInt32BE(width, 4);
  return bytes;
};

it("wraps DIFF and LUMA components modulo 256", () => {
  expect(Array.from(decodeQoiImage(fixture("40")).data)).toEqual([254, 254, 254, 255]);
  expect(Array.from(decodeQoiImage(fixture("8000")).data)).toEqual([216, 224, 216, 255]);
});
it("initializes the index with transparent black", () => {
  expect(Array.from(decodeQoiImage(fixture("00")).data)).toEqual([0, 0, 0, 0]);
});

for (const channels of [3, 4]) it.each([false, true])(`honors QOI channels=${channels} without changing index state, retained=%s`, async retained => {
  for (const [ops, pixels] of [
    ["00", [0, 0, 0, 0]],
    ["ff12345600fe01020314", [18, 52, 86, 0, 1, 2, 3, 0, 18, 52, 86, 0]],
  ] as const) {
    const input = fixture(ops, pixels.length / 4);
    input[12] = channels;
    const expected = Uint8Array.from(pixels, (value, i) => channels === 3 && i % 4 === 3 ? 255 : value);
    if (!retained) expect(decodeQoiImage(input).data).toEqual(expected);
    else {
      const data = new Uint8Array(expected.length);
      await decodeQoiToStorage({size: input.length, async read(offset, length) {return input.subarray(offset, offset + length);}}, {
        allocate() {return 0;},
        async read(offset, length) {return data.subarray(offset, offset + length);},
        async write(offset, bytes) {data.set(bytes, offset);},
      }, new AbortController().signal);
      expect(data).toEqual(expected);
    }
  }
});
for (const ops of ["fe12", "ff123456", "a0", "c1", "fe123456c0"]) {
  it(`rejects truncated or oversized pixels: ${ops}`, () => {
    expect(() => decodeQoiImage(fixture(ops))).toThrow(/QOI/);
  });
}
it("rejects invalid headers and end markers", () => {
  for (const [position, value] of [[0, 0], [7, 0], [12, 2], [13, 2]] as const) {
    const bytes = fixture("c0"); bytes[position] = value;
    expect(() => readQoiMetadata(bytes)).toThrow(/QOI/);
  }
  const bytes = fixture("c0"); bytes[bytes.length - 1] = 0;
  expect(() => decodeQoiImage(bytes)).toThrow(/end marker/);
});
it("honors pixel limits before allocating", () => {
  expect(() => decodeQoiImage(fixture("c1", 2), { limitInputPixels: 1 })).toThrow(/pixel limit/);
});
it("decodes runs across bounded storage blocks", async () => {
  const input = fixture("fd".repeat(33) + "c3", 2050), data = new Uint8Array(2050 * 4);
  const result = await decodeQoiToStorage({ size: input.length, async read(offset, length) { expect(length).toBeLessThanOrEqual(4096); return input.subarray(offset, offset + length); } }, {
    allocate(length) { expect(length).toBe(data.length); return 0; },
    async read(offset, length) { return data.subarray(offset, offset + length); },
    async write(offset, bytes) { expect(bytes.length).toBeLessThanOrEqual(4096); data.set(bytes, offset); }
  }, new AbortController().signal);
  expect(result.width).toBe(2050);
  expect(data).toEqual(decodeQoiImage(input).data);
  expect(Array.from(data.subarray(-4))).toEqual([0, 0, 0, 255]);
});

for (const flag of [0, 1]) {
  it(`preserves QOI colorspace flag ${flag} in metadata and both decoders`, async () => {
    const input = fixture("fe804020");
    input[13] = flag;
    const expected = flag === 1 ? { magickColorspace: "RGB", gamma: 1 } : { space: "srgb" };
    expect(readQoiMetadata(input)).toMatchObject(expected);
    const decoded = decodeQoiImage(input);
    expect(decoded).toMatchObject(expected);
    expect([...decoded.data]).toEqual([128, 64, 32, 255]);
    const data = new Uint8Array(4);
    const stored = await decodeQoiToStorage({
      size: input.length,
      async read(offset, length) { return input.subarray(offset, offset + length); }
    }, {
      allocate() { return 0; },
      async read(offset, length) { return data.subarray(offset, offset + length); },
      async write(offset, bytes) { data.set(bytes, offset); }
    }, new AbortController().signal);
    expect(stored).toMatchObject(expected);
    expect(data).toEqual(decoded.data);
  });
}
for (const retained of [false, true]) {
  for (const suffix of [Buffer.from([10]), fixture("feffffff")]) {
    it(`reads the first QOI with trailing bytes (retained=${retained}, suffix=${suffix.length})`, async () => {
      const input = Buffer.concat([fixture("fe804020"), suffix]);
      const data = new Uint8Array(4);
      if (retained) {
        await decodeQoiToStorage({ size: input.length, async read(offset, length) { return input.subarray(offset, offset + length); } }, {
          allocate() { return 0; },
          async read(offset, length) { return data.subarray(offset, offset + length); },
          async write(offset, bytes) { data.set(bytes, offset); }
        }, new AbortController().signal);
      } else data.set(decodeQoiImage(input).data);
      expect(Array.from(data)).toEqual([128, 64, 32, 255]);
    });
  }
}
it("does not skip an invalid end marker to find a valid marker later", () => {
  const input = Buffer.concat([fixture("fe804020"), fixture("feffffff")]);
  input[18] = 1;
  expect(() => decodeQoiImage(input)).toThrow("Invalid QOI end marker");
});

it("decodes split RGBA opcodes with bounded source reads and owned output blocks", async () => {
  const count = 3001, input = fixture("ff12345678".repeat(count), count), chunks: Uint8Array[] = [];
  await decodeQoiToStorage({
    size: input.length,
    async read(offset, length) {
      expect(length).toBeLessThanOrEqual(4096);
      return input.subarray(offset, offset + length);
    },
  }, {
    allocate() { return 19; },
    async read() { throw new Error("unexpected storage read"); },
    async write(offset, bytes) {
      expect(offset).toBe(19 + chunks.reduce((n, chunk) => n + chunk.length, 0));
      expect(bytes.length).toBeLessThanOrEqual(4096);
      chunks.push(bytes);
    },
  }, new AbortController().signal);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(Array.from({length: count}, () => [18, 52, 86, 120]).flat()));
});

it.each(["read", "write", "abort", "short"])("closes retained QOI decoding after %s failure", async failure => {
  const input = fixture("fd".repeat(33) + "c3", 2050), controller = new AbortController();
  const close = vi.spyOn(RustQoiDecoder.prototype, "close");
  try {
    await expect(decodeQoiToStorage({
      size: input.length,
      async read(offset, length) {
        if (offset && failure === "read") throw new Error("read failed");
        return input.subarray(offset, offset + length - Number(offset > 0 && failure === "short"));
      },
    }, {
      allocate() { return 0; },
      async read() { throw new Error("unexpected storage read"); },
      async write() {
        if (failure === "write") throw new Error("write failed");
        if (failure === "abort") controller.abort(new Error("aborted"));
      },
    }, controller.signal)).rejects.toThrow();
    expect(close).toHaveBeenCalled();
    const decoder = close.mock.contexts[0]!;
    expect(() => [...decoder.push(new Uint8Array())]).toThrow("closed");
  } finally { close.mockRestore(); }
});
