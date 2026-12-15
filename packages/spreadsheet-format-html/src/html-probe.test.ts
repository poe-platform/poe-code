import { expect, it } from "vitest";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { probeHtml } from "./html.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 100 }
};

it.each(["utf8", "utf16le", "utf16be"] as const)("probes %s HTML with and without a BOM within the 200-byte prefix", encoding => {
  for (const bom of ["", "\ufeff"]) {
    for (const [html, expected] of [
      ['<html><body><table><tr><td>7</td><td>café</td></tr></table></body></html>', true],
      [' '.repeat(200) + '<html><body><table><tr><td>7</td></tr></table></body></html>', false]
    ] as const) {
      const bytes = Buffer.from(bom + html, encoding === "utf8" ? "utf8" : "utf16le");
      if (encoding === "utf16be") bytes.swap16();
      const original = Uint8Array.from(bytes);
      expect(probeHtml(bytes, context)).toBe(expected);
      expect(Uint8Array.from(bytes)).toEqual(original);
    }
  }
});

it("stops the UTF-16LE BOM probe at 200 bytes", () => {
  for (const [padding, expected] of [[94, true], [95, false]] as const) {
    const bytes = Buffer.from('\ufeff' + ' '.repeat(padding) + '<html><body><table><tr><td>7</td></tr></table></body></html>', "utf16le");
    expect(probeHtml(bytes, context)).toBe(expected);
  }
});

it("preserves input limits and cancellation when probing BOM-marked UTF-16LE HTML", () => {
  const bytes = Buffer.from('\ufeff<html><body><table><tr><td>7</td></tr></table></body></html>', "utf16le");
  expect(probeHtml(bytes, { ...context, limits: { ...context.limits, inputBytes: bytes.length } })).toBe(true);
  expect(() => probeHtml(bytes, { ...context, limits: { ...context.limits, inputBytes: bytes.length - 1 } }))
    .toThrow("ssconvert HTML input bytes limit exceeded");
  const controller = new AbortController();
  const reason = new Error("cancelled HTML probe");
  controller.abort(reason);
  expect(() => probeHtml(bytes, { ...context, signal: controller.signal })).toThrow(reason);
});
