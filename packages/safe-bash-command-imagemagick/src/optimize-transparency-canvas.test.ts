import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7: later frames compare against the optimized canvas.

  it.each([
    [["#1a3b5280", "#1a3b5280", "#1a3b5280"], "1a3b52801a3b52001a3b5200"],
    [["#1a3b5280", "#1a3b5280", "#1a3b52c0"], "1a3b52801a3b52001a3b52c0"],
    [["#1a3b5280", "#1a3b5280"], "1a3b52801a3b5200"],
    [["#1a3b52", "#1a3b52", "#1a3b52"], "1a3b52ff1a3b52001a3b5200"],
  ] as const)(`sync retains optimized canvas for %j`, async (colors, expected) => {
    const files = new Map<string, Uint8Array>();

    const chunks: Uint8Array[] = [];
    const args = [...colors.map(color => `xc:${color}`), "-layers", "OptimizeTransparency", "-depth", "8", "rgba:-"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? Buffer.from(result.stdoutBytes) : Buffer.concat(chunks);
    expect(output.toString("hex")).toBe(expected);
  });
