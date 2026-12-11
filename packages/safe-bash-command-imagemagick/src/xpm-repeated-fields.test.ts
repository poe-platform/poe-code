import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  // ImageMagick 7.1.2-35 Q16-HDRI selects the first field at the highest priority.
  it.each([
    ["c red c blue", [255, 0, 0, 255]],
    ["m blue m red", [0, 0, 255, 255]],
    ["g blue g red", [0, 0, 255, 255]],
    ["g4 blue g4 red", [0, 0, 255, 255]],
    ["s red s blue", [255, 0, 0, 255]],
    ["g blue c red", [255, 0, 0, 255]],
    ["c red g blue c blue", [255, 0, 0, 255]],
    ["c None c red", [0, 0, 0, 0]],
    ["c red c None", [255, 0, 0, 255]]
  ] as const)(`uses the first repeated XPM field (sync): %s`, async (fields, pixel) => {
    const input = new TextEncoder().encode(`/* XPM */
static char *icon[] = {
"3 1 3 1",
"a ${fields}",
"b c blue",
". c None",
"ab."
};`);
    const files = new Map([["/icon.xpm", input]]);

    const args = ["/icon.xpm", "-depth", "8", "rgba:-"];

    const stdout: number[] = [];

    const result = runMagickCliSync(args, files);
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect("stdoutBytes" in result ? result.stdoutBytes : Uint8Array.from(stdout)).toEqual(
      Uint8Array.from([...pixel, 0, 0, 255, 255, 0, 0, 0, 0])
    );
  });
