import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

  it.each([
    ["#00ff00", "srgb(0,255,0)"],
    ["#0f0", "srgb(0,255,0)"],
    ["rgb(1,2,3)", "srgb(1,2,3)"],
    ["gray(50%)", "srgb(50%,50%,50%)"],
    ["hsl(120,100%,50%)", "srgb(0,255,0)"],
    ["RGB (0, 255, 0)", "srgb(0,255,0)"],
    ["lime", "srgb(0,255,0)"],
    ["DodgerBlue", "srgb(30,144,255)"],
  ])(`sync: formats literal pixel color %s`, async (expression, stdout) => {
    const args = ["xc:red", "-format", `%[pixel:${expression}]`, "info:"];
    let output = "", stderr = "";

const result = runConvertCliSync(args, new Map());
    { output = result.stdout; stderr = result.stderr; }
    expect({ exitCode: result.exitCode, stderr, stdout: output }).toEqual({ exitCode: 0, stderr: "", stdout });
  });

  it.each([
    ["i<w/2 ? rgb(0,255,0) : blue", "RGB", [0, 255, 0, 255, 0, 0, 255, 255]],
    ["u*#808080", "RGB", [128, 0, 0, 255, 128, 0, 0, 255]],
    ["gray(50%)", "RGB", [128, 128, 128, 255, 128, 128, 128, 255]],
    ["hsl(120,100%,50%)", "RGB", [0, 255, 0, 255, 0, 255, 0, 255]],
    ["rgba(0,255,0,0.5)", "RGBA", [0, 255, 0, 128, 0, 255, 0, 128]],
    ["#00ff0080", "RGBA", [0, 255, 0, 128, 0, 255, 0, 128]],
    ["rgb(0,255,0)", "G", [255, 255, 0, 255, 255, 255, 0, 255]],
    ["rgb(100%,0%,0%)*(3%2)", "RGB", [255, 0, 0, 255, 255, 0, 0, 255]],
    ["#000100020003*65535/255", "RGB", [1, 2, 3, 255, 1, 2, 3, 255]],
    ["max(#800000,0)", "RGB", [128, 0, 0, 255, 128, 0, 0, 255]],
    ["i<w/2 ? lime : blue", "RGB", [0, 255, 0, 255, 0, 0, 255, 255]],
    ["#12", "RGB", null], ["#gg0000", "RGB", null],
    ["rgb(1,2,3", "RGB", null], ["rgb(1,2,3)+", "RGB", null],
    ["rgb(1,2,3).r", "RGB", null],
  ] as const)(`sync: evaluates color literal %s with %s channels`, async (expression, channels, expected) => {
    const sentinel = new TextEncoder().encode("keep");
    const files = new Map([["out.png", sentinel]]);

    const args = ["-size", "2x1", "xc:red", "-alpha", "set", "-channel", channels, "-fx", expression, "+channel", "-depth", "8", "out.png"];

    const result = runConvertCliSync(args, files);
    const output = files.get("out.png")!;
    expect(result.exitCode).toBe(expected ? 0 : 1);
    expect(expected ? Array.from(decodeImage(output).data) : output).toEqual(expected ?? sentinel);
  });
