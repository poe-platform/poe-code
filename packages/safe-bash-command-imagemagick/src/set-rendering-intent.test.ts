import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  it.each([
    { args: ["-set", "rendering-intent", "Relative"], expected: "||", missing: ["rendering-intent", "intent", "demo"] },
    { args: ["-set", "rendering-intent", "Saturation"], expected: "||", missing: ["rendering-intent", "intent", "demo"] },
    { args: ["-set", "PROPERTY:Rendering-Intent", "Relative"], expected: "||", missing: ["rendering-intent", "intent", "demo"] },
    { args: ["-intent", "Saturation"], expected: "|Saturation|", missing: ["rendering-intent", "demo"] },
    { args: ["-intent", "Saturation", "-set", "rendering-intent", "Relative"], expected: "|Saturation|", missing: ["rendering-intent", "demo"] },
    { args: ["-set", "demo", "Saturation"], expected: "||Saturation", missing: ["rendering-intent", "intent"] }
  ])(`keeps rendering-intent out of string properties (sync): $args`, async ({ args, expected, missing }) => {

    const files = new Map<string, Uint8Array>();
    const argv = ["xc:red", ...args, "-format", "%[rendering-intent]|%[intent]|%[demo]", "info:"];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(expected);
    expect(result.stderr).toBe(
      missing.map(key => `magick: unknown image property '%[${key}]'\n`).join("")
    );
  });
