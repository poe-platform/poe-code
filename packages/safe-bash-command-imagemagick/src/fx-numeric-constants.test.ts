import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native: magick 'xc:#20408070' 'xc:#90a0b0c0' +append -strip PNG32:-
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVQI12NUcGgoKEgwCAAAC5ICopdym6wAAAAASUVORK5CYII=", "base64");

  it.each([
    ["QuantumScale*32767", 127],
    ["MaxRGB/65535", 255],
    ["epsilon*5e11", 128],
    ["phi/2", 206],
    ["1/QuantumRange*32767", 127],
    ["pi/4", 200],
  ])(`sync: resolves FX %s on every selected channel`, async (expression, value) => {
    const files = new Map([["input.png", input]]);

    const args = ["input.png", "-channel", "RGB", "-fx", expression, "out.png"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual([value, value, value, 112, value, value, value, 192]);
  });
