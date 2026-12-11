import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick does not store these reserved names as string properties.

  it.each([
    { edits: ["-set", "gravity", "West"], format: "%[gravity];", stdout: ";", warning: "gravity" },
    { edits: ["-set", "intent", "Perceptual"], format: "%[intent];", stdout: ";", warning: "intent" },
    { edits: ["-set", "interpolate", "Nearest"], format: "%[interpolate];", stdout: ";", warning: "interpolate" },
    { edits: ["-set", "GRAVITY", "West"], format: "%[gravity];", stdout: ";", warning: "gravity" },
    { edits: ["-gravity", "East", "-set", "gravity", "West"], format: "%[gravity];", stdout: "East;" },
    { edits: ["-set", "demo", "amber"], format: "%[demo]|%[option:demo]|%[artifact:demo]", stdout: "amber||", warning: "option:demo", secondWarning: "artifact:demo" },
    { edits: ["-set", "filter", "Box"], format: "%[filter];", stdout: "Box;" }
  ])(`preserves native property lookup (sync): $edits`, async ({ edits, format, stdout: expected, warning, secondWarning }) => {
    const argv = ["xc:red", ...edits, "-format", format, "info:-"];

    const result = runMagickCliSync(argv, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe(expected);
    expect(result.stderr).toBe(
      [warning, secondWarning].filter(Boolean).map(key => `magick: unknown image property '%[${key}]'\n`).join("")
    );
  });
