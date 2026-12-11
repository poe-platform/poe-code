import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native: magick 'xc:#20408070' 'xc:#90a0b0c0' +append -strip PNG32:-
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVQI12NUcGgoKEgwCAAAC5ICopdym6wAAAAASUVORK5CYII=", "base64");

  it.each([
    ["isnan(acos(2))", 255],
    ["isnan(sqrt(-1))", 255],
    ["isnan(u)", 0],
    ["isnan(0)", 0],
    ["isnan(sqrt(1))", 0],
    ["isnan(exp(1000))", 0],
  ])(`sync: matches native FX %s and preserves unselected channels`, async (expression, red) => {
    const files = new Map([["input.png", input]]);

    const args = ["input.png", "-channel", "R", "-fx", expression, "out.png"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual([red, 64, 128, 112, red, 160, 176, 192]);
  });
