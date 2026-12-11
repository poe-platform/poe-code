import { decodeImage } from "@poe-code/image-ast";
import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

  it.each([
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "1"], order: "RBG" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "+insert"], order: "BRG" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "1", "xc:black"], order: "RBGKWW" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-reverse"], order: "BGR" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "-1"], order: "RBG" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "0"], order: "BRG" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "2"], order: "RGB" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "1.9"], order: "RBG" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "-insert", "+1+1"], order: "RBG" },
    { inputs: ["xc:red", "xc:lime", "xc:blue", "+insert", "-insert", "1"], order: "BGR" },
    { inputs: ["xc:red", "+insert", "xc:lime", "xc:blue"], order: "RGB" },
    { inputs: ["xc:red", "(", "xc:lime", "xc:blue", "+insert", ")"], order: "RBG" },
  ])(`moves the last montage tile via sync: $inputs`, async ({ inputs, order }) => {
    const args = ["-background", "white", "-geometry", "1x1+0+0", "-tile", "3x", ...inputs, "ppm:-"];

    let output: Uint8Array;
    {
      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    const image = decodeImage(output);
    expect([image.width, image.height]).toEqual([3, order.length / 3]);
    const colors: Record<string, number[]> = { R: [255, 0, 0, 255], G: [0, 255, 0, 255], B: [0, 0, 255, 255], K: [0, 0, 0, 255], W: [255, 255, 255, 255] };
    expect([...image.data]).toEqual([...order].flatMap(color => colors[color]!));
  });

  it.each([
    ["+insert", "xc:red"],
    ["xc:red", "xc:lime", "xc:blue", "-insert", "3"],
    ["xc:red", "xc:lime", "xc:blue", "-insert", "-2"],
    ["xc:red", "-insert", "nope"],
    ["xc:red", "-insert", "+"],
    ["xc:red", "-insert", "1+1"],
    ["xc:red", "-insert"],
  ])(`rejects invalid montage insertion without overwriting output via sync: %j`, async (...inputs) => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map([["out.ppm", original]]);

    const args = [...inputs, "out.ppm"];
    const result = runMontageCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toContain("unrecognized option");
    expect(files.get("out.ppm")).toEqual(original);
  });

  it(`keeps labels attached to inserted montage tiles via sync`, async () => {
    const outputs = [];
    for (const inputs of [
      ["-label", "A", "xc:red", "-label", "B", "xc:lime", "-label", "C", "xc:blue", "-insert", "1"],
      ["-label", "A", "xc:red", "-label", "C", "xc:blue", "-label", "B", "xc:lime"]
    ]) {
      const args = ["-geometry", "20x1+0+0", "-tile", "3x", ...inputs, "ppm:-"];

      const result = runMontageCliSync(args, new Map());
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      outputs.push(decodeImage(result.stdoutBytes!));
    }
    expect(outputs[0]).toEqual(outputs[1]);
  });
