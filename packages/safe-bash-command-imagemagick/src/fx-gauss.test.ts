import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native: magick 'xc:#20408070' 'xc:#90a0b0c0' +append -strip PNG32:-
const input = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAABCAYAAAD0In+KAAAAEUlEQVQI12NUcGgoKEgwCAAAC5ICopdym6wAAAAASUVORK5CYII=", "base64");

  it.each([
    ["gauss(0)", [102, 102]],
    ["gauss(1)", [62, 62]],
    ["gauss(-1)", [62, 62]],
    ["gauss(2)", [14, 14]],
    ["gauss(10)", [0, 0]],
    ["gauss(u)", [101, 87]],
  ])(`sync: matches native FX %s and preserves unselected channels`, async (expression, red) => {
    const files = new Map([["input.png", input]]);

    const args = ["input.png", "-channel", "R", "-fx", expression, "out.png"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual([red[0], 64, 128, 112, red[1], 160, 176, 192]);
  });

it.each(["gauss()", "gauss(1,2)"])("rejects invalid arity: %s", expression => {
  const original = new Uint8Array([1, 2, 3]);
  const files = new Map([["input.png", input], ["out.png", original]]);
  const result = runConvertCliSync(["input.png", "-fx", expression, "out.png"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("expects 1 arguments");
  expect(files.get("out.png")).toEqual(original);
});
