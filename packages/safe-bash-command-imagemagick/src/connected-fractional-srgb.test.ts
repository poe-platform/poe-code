import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

 for (const [color, expected] of [
  ["#b66829", "srgb(40.1961%,32.549%,25.4902%)"],
  ["#b56829", "srgb(102,83,65)"],
  ["#b56929", "srgb(40%,32.7451%,25.4902%)"],
  ["#b5682a", "srgb(40%,32.549%,25.6863%)"],
 ]) it(`reports the merged mean for ${color} (sync)`, async () => {
  const args = ["xc:#173e59", `xc:${color}`, "+append", "-fuzz", "80%", "-define", "connected-components:verbose=true", "-connected-components", "4", "null:"];

  const result = runConvertCliSync(args, new Map());
  expect(result).toEqual({ exitCode: 0, stderr: "", stdout: `Objects (id: bounding-box centroid area mean-color):\n  0: 2x1+0+0 0.5,0.0 2 ${expected}\n` });
 });
