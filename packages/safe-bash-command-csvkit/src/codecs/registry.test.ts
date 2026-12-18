import { expect, test, vi } from "vitest";
import { pythonCodecs, resolveCodec } from "./python.js";

// Recorded Python text codec results; production and tests never invoke host Python.
test.each([
  ["shift_jis", "96bc914f0a93fa967b0a", "名前\n日本\n"],
  ["iso2022_jp", "1b24424c3e41301b28420a1b2442467c4b5c1b28420a", "名前\n日本\n"],
  ["utf-32", "fffe0000610000000a000000e90000000a000000", "a\né\n"],
  ["cp273", "81255125", "a\né\n"],
  ["unicode_escape", "615c6e5c75303065395c6e", "a\né\n"],
])("%s decodes whole and split input", async (encoding, hex, expected) => {
  const { codec, encoding: name } = resolveCodec(pythonCodecs, encoding);
  const bytes = Uint8Array.from(Buffer.from(hex, "hex"));
  const signal = new AbortController().signal;
  expect(await codec.decode(bytes, name, signal)).toBe(expected);
  const source = { async *[Symbol.asyncIterator]() { for (const byte of bytes) yield Uint8Array.of(byte); } };
  let result = "";
  for await (const text of codec.decodeStream!(source, name, signal)) result += text;
  expect(result).toBe(expected);
});

test("an incomplete multibyte input is a decode error, not a capability blocker", async () => {
  const { codec, encoding } = resolveCodec(pythonCodecs, "shift_jis");
  await expect(codec.decode(Uint8Array.of(0x93), encoding, new AbortController().signal))
    .rejects.toMatchObject({ exceptionClass: "UnicodeDecodeError", status: 1 });
});

test('decoder cancellation preserves the reason and retires its worker', async () => {
  const { openPythonCodec } = await import('./registry.js');
  const controller = new AbortController();
  const session = await openPythonCodec('shift_jis', 'decode', controller.signal);
  const reason = new Error('cancel codec');
  const pending = session.call(['data', '93fa', false, false]);
  controller.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(() => session.call(['data', '', true, false])).toThrow(reason);
  await session.close();
});

test('stateful encoders retain shift state across writes', async () => {
  const { openPythonCodec } = await import('./registry.js');
  const session = await openPythonCodec('iso2022_jp', 'encode', new AbortController().signal);
  try {
    expect(await session.call(['data', '日', false, false])).toBe('1b2442467c');
    expect(await session.call(['data', '本', false, false])).toBe('4b5c');
    expect(await session.call(['data', '\n', false, false])).toBe('1b28420a');
  } finally { await session.close(); }
});


test("non-text transforms return Python lookup errors", async () => {
  const { codec, encoding } = resolveCodec(pythonCodecs, "base64");
  await expect(codec.decode(Uint8Array.of(0x61), encoding, new AbortController().signal))
    .rejects.toMatchObject({ exceptionClass: "LookupError", status: 1 });
});

test("multibyte state survives the 8192-byte decode window", async () => {
  const { codec, encoding } = resolveCodec(pythonCodecs, "shift_jis");
  const retain = vi.fn();
  const prefix = "a".repeat(8191);
  const bytes = Uint8Array.from([...new TextEncoder().encode(prefix), 0x93, 0xfa, 0x0a]);
  let result = "";
  for await (const text of codec.decodeStream!({ async *[Symbol.asyncIterator]() { yield bytes; } }, encoding, new AbortController().signal, retain)) result += text;
  expect(result).toBe(prefix + "日\n");
  expect(retain).toHaveBeenCalledExactlyOnceWith(8192);
});

test('Unicode escape warnings do not turn successful decoding into a capability error', async () => {
  const { codec, encoding } = resolveCodec(pythonCodecs, 'unicode_escape');
  expect(await codec.decode(new TextEncoder().encode('name\n\\q\n'), encoding, new AbortController().signal)).toBe('name\n\\q\n');
});
