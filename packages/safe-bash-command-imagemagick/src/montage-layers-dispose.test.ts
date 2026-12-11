import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

it.each(["dispose", "previous", "first-previous", "first-background", "translucent", "reversed", "control"] as const)(`renders disposal canvases via sync: %s`, async variant => {

  const translucent = variant === "translucent" || variant === "reversed";
  const args = ["-background", "white", "(", "-size", translucent ? "1x1" : "2x1", translucent ? "xc:rgba(255,0,0,0.5)" : "xc:red", "-repage", translucent ? "1x1+0+0" : "3x1+0+0",
    ...(variant.startsWith("first-") ? ["-set", "dispose", variant === "first-previous" ? "Previous" : "Background"] : []), ")",
    "(", "-size", "1x1", "xc:blue", "-repage", "3x1+1+0",
    ...(variant === "previous" ? ["-set", "dispose", "Previous"] : []), ")",
    ...(variant === "control" ? [] : ["-layers", "dispose"]), ...(variant === "reversed" ? ["-reverse"] : []), "-tile", "1x", "-geometry", "+0+0", "-depth", "8", "ppm:-"];
  let bytes: Uint8Array;
  {
    const result = runMontageCliSync(args, new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    bytes = result.stdoutBytes!;
  }
  const red = [255, 0, 0], blue = [0, 0, 255], white = [255, 255, 255];
  expect([...bytes]).toEqual([
    ...new TextEncoder().encode(`P6\n${translucent ? 1 : variant === "control" ? 2 : 3} 2\n255\n`),
    ...(translucent ? (variant === "reversed" ? [255, 64, 64, 255, 127, 127] : [255, 127, 127, 255, 64, 64]) : variant.startsWith("first-") ? [...white, ...white, ...white, ...white, ...white, ...white]
      : [...red, ...red, ...(variant === "control" ? [] : white),
        ...(variant === "control" ? blue : [...red, ...red]), ...white])
  ]);
});
