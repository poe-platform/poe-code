import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native: magick 'xc:#20408070' 'xc:#90a0b0c0' +append -strip PNG32:-
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVQI12NUcGgoKEgwCAAAC5ICopdym6wAAAAASUVORK5CYII=", "base64");

  it.each([
    ["sinc(u)", [248, 141]],
    ["sinc(0)", [0, 0]],
    ["sinc(0.5)", [162, 162]],
    ["sinc(-0.5)", [162, 162]],
    ["sinc(1)", [0, 0]],
    ["sinc(1.5)+0.5", [73, 73]],
  ])(`sync: matches native FX %s and preserves unselected channels`, async (expression, red) => {
    const files = new Map([["input.png", input]]);

    const args = ["input.png", "-channel", "R", "-fx", expression, "out.png"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual([red[0], 64, 128, 112, red[1], 160, 176, 192]);
  });
