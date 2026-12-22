import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "./index.js";
import { readXpmFromSource } from "./xpm.js";

const xpm = (color: string): Uint8Array => new TextEncoder().encode(`/* XPM */\nstatic char *tile[] = {"1 1 1 1", "A c ${color}", "A"};`);

it.each(["#1230", "#11223300", "#123456789abc0000"])("keeps XPM hex alpha opaque in metadata: %s", async color => {
  const input = xpm(color);
  const metadata = { channels: 3, hasAlpha: false };
  expect(readImageMetadata(input)).toMatchObject(metadata);
  expect(decodeImage(input)).toMatchObject(metadata);
  const source = { size: input.length, async read(position: number, length: number) { return input.slice(position, position + length); } };
  expect(await readXpmFromSource(source, undefined, new AbortController().signal)).toMatchObject(metadata);
});

it.each(["#123g", "#112233gg", "#123456789abczzzz", "#12345", "#1234567", "#1234567890", "#12345678901234567890"])("rejects malformed XPM hex colors: %s", async color => {
  const input = xpm(color);
  expect(() => decodeImage(input)).toThrow("Invalid XPM color");
  const source = { size: input.length, async read(position: number, length: number) { return input.slice(position, position + length); } };
  await expect(readXpmFromSource(source, undefined, new AbortController().signal)).rejects.toThrow("Invalid XPM color");
});

// Recorded ImageMagick 7.1.2-35 Q16-HDRI samples; None activates palette alpha.
it.each([
  ["#ff000080", "None", false, 0x8080],
  ["#ff000080", "None", true, 0x8080],
  ["#f008", "None", false, 0x8888],
  ["#ffff000000008081", "None", false, 0x8081],
  ["#ff000000", "None", false, 0],
  ["#ff000080", "white", false, 0xffff],
  ["rgba(255,0,0,0.5)", "white", false, 0xffff],
  ["rgba(255,0,0,0.5)", "None", false, 0x8000]
] as const)("decodes latent XPM alpha for %s with %s (None first: %s)", async (color, other, first, alpha) => {
  const palette = [`a c ${color}`, "b c blue", `c c ${other}`];
  if (first) palette.reverse();
  const lines = ["3 2 3 1", ...palette, "abc", "cba"];
  const input = new TextEncoder().encode(`/* XPM */\nstatic char *tile[] = {${lines.map(line => JSON.stringify(line)).join(",")}};`);
  const hasAlpha = other === "None";
  const red = [65535, 0, 0, alpha], blue = [0, 0, 65535, 65535];
  const third = hasAlpha ? [0, 0, 0, 0] : [65535, 65535, 65535, 65535];
  const expected16 = Uint16Array.from([...red, ...blue, ...third, ...third, ...blue, ...red]);
  const expected8 = Uint8Array.from(expected16, value => Math.round(value / 257));
  const metadata = { width: 3, height: 2, hasAlpha, channels: hasAlpha ? 4 : 3 };
  const decoded = decodeImage(input);
  expect(decoded).toMatchObject(metadata);
  expect(decoded.data).toEqual(expected8);
  expect(decoded.data16 ?? Uint16Array.from(decoded.data, value => value * 257)).toEqual(expected16);
  if (!hasAlpha) expect(decoded.indexedColors?.every(color => Math.floor(color / 16777216) === 255)).toBe(true);

  const source = { size: input.length, async read(position: number, length: number) { return input.slice(position, position + length); } };
  const backing = new Uint8Array(128);
  let end = 0;
  const stored = await readXpmFromSource(source, {
    allocate(length) { const position = end; end += length; return position; },
    async write(position, bytes) { backing.set(bytes, position); },
    async read(position, length) { return backing.slice(position, position + length); }
  }, new AbortController().signal);
  expect(stored).toMatchObject(metadata);
  const data = backing.slice(stored.position, stored.position + expected8.length);
  expect(data).toEqual(expected8);
  expect(stored.storedData16
    ? new Uint16Array(backing.buffer, stored.storedData16.position, stored.storedData16.length)
    : Uint16Array.from(data, value => value * 257)).toEqual(expected16);
});
