import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { suppliedSansFont } from "./sans-font.js";

it("preserves DejaVu Sans 2.35 bytes, admission and independent ownership", () => {
  const admit = vi.fn();
  const font = suppliedSansFont(admit);
  expect(font.id).toBe("DejaVuSans");
  expect(createHash("sha256").update(font.bytes).digest("hex")).toBe("3fdf69cabf06049ea70a00b5919340e2ce1e6d02b0cc3c4b44fb6801bd1e0d22");
  expect(admit.mock.calls).toEqual([[font.bytes.length]]);
  font.bytes.fill(0);
  expect(suppliedSansFont().bytes.some(value => value !== 0)).toBe(true);
});

it("propagates allocation refusal before decoding a font", () => {
  const decode = vi.spyOn(globalThis, "atob");
  try {
    expect(() => suppliedSansFont(() => { throw new Error("font budget"); })).toThrow("font budget");
    expect(decode).not.toHaveBeenCalled();
  } finally {
    decode.mockRestore();
  }
});
