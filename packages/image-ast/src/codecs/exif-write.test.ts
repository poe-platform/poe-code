import { expect, it, vi } from "vitest";
import { writeExif } from "./exif-write.js";

it("rejects oversized numeric EXIF before allocating its payload", () => {
  const bytes = Uint8Array;
  const allocations: number[] = [];
  vi.stubGlobal("Uint8Array", new Proxy(bytes, {
    construct(target, args) {
      if (typeof args[0] === "number") {
        allocations.push(args[0]);
        if (args[0] > 16 * 1024 * 1024) throw new Error("Oversized allocation");
      }
      return Reflect.construct(target, args);
    }
  }));
  try {
    expect(() => writeExif({ width: 1, height: 1 }, {
      exif: { ifd3: { GPSLatitude: "1 ".repeat(2 * 1024 * 1024 + 1) } }
    })).toThrow("EXIF profile exceeds 16 MiB");
    expect(Math.max(...allocations)).toBeLessThanOrEqual(16 * 1024 * 1024);
  } finally { vi.unstubAllGlobals(); }
});
