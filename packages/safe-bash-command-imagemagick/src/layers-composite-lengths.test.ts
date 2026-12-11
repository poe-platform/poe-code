import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI keeps unmatched destination frames.

  it.each([
    { destinations: ["red", "blue", "black"], sources: ["lime", "yellow"], expected: "00ff00ffff00000000" },
    { destinations: ["red", "blue"], sources: ["lime", "yellow", "black"], expected: "00ff00ffff00" },
    { destinations: ["red", "blue", "black"], sources: ["lime"], expected: "00ff0000ff0000ff00" },
    { destinations: ["red"], sources: ["lime", "yellow", "black"], expected: "00ff00ffff00000000" },
  ])(`sync: composites $destinations with $sources`, async ({ destinations, sources, expected }) => {
    const argv = [...destinations.map(color => `xc:${color}`), "null:", ...sources.map(color => `xc:${color}`),
      "-layers", "Composite", "-depth", "8", "rgb:-"];

    const files = new Map<string, Uint8Array>();
    const stdout: Uint8Array[] = [];

    const result = runMagickCliSync(argv, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    const output = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(stdout);
    expect(Buffer.from(output).toString("hex")).toBe(expected);
  });
