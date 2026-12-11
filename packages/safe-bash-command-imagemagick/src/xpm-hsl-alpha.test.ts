import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each([
    ["hsl(180,50%,50%,0.25)", 255],
    ["hsla(180,50%,50%,25%)", 255],
    ["hsla(180,50%,50%,0.25)", 64],
    ["hsl(180,50%,50%)", 255],
    ["hsla(180,50%,50%,0.25%)", 163],
    ["hsla(180,50%,50%,2)", 255]
  ] as const)(`matches native XPM HSL alpha (sync, %s)`, async (color, alpha) => {
    // ImageMagick 7.1.2-35 Q16-HDRI: icon.xpm -depth 8 rgba:-.
    const input = new TextEncoder().encode(`/* XPM */
static char *icon[] = {
"3 1 3 1",
"a c ${color}",
"b c blue",
". c None",
"ab."
};`);
    const files = new Map([["/icon.xpm", input]]);

    const args = ["/icon.xpm", "-depth", "8", "rgba:/pixel.raw"];

    const result = runConvertCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = files.get("/pixel.raw")!;
    expect(output[3]).toBe(alpha);
    expect(Array.from(output)).toEqual([64, 191, 191, alpha, 0, 0, 255, 255, 0, 0, 0, 0]);
  });
