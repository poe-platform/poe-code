import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { expect, it, onTestFinished } from "vitest";

import { runConvertCli, runMagickCli } from "./index.js";

// Recorded ImageMagick 7.1.2-35 Q16-HDRI coordinates and unchanged 2x2 RGBA pixels.
const input = Buffer.from("89504e470d0a1a0a0000000d494844520000000200000002080600000072b60d240000001a49444154789c63b824a7f15f638b4d3d839ccd1d86693d4d8c003eed068a7a1c1a120000000049454e44ae426082", "hex");
const pixels = "d21e28ff28b43c7f1e3cdc00968c8201";
const setters = ["red-primary", "green-primary", "blue-primary", "white-point"];
const coordinates = [
  { value: "(0.64,0.33)", expected: [0.64, 0.33] },
  { value: "0.64,0.33%", expected: [0.64, 0.33] },
  { value: "0.64,0.33", expected: [0.64, 0.33] },
  { value: "0.64x0.33", expected: [0.64, 0.33] },
  { value: "6.4e-1,3.3e-1", expected: [0.64, 0.33] },
  { value: "-0.01,0.33", expected: [-0.01, 0.33] },
  { value: "1.01,0.33", expected: [1.01, 0.33] },
  { value: "0,0", expected: [0, 0] },
  { value: "0.68,0.4", expected: [0.68, 0.4] }
];

function checkMiff(output: Uint8Array, name: string, expected: number[]) {
  const end = output.indexOf(0x1a);
  expect(end).toBeGreaterThan(0);
  const header = new TextDecoder().decode(output.subarray(0, end));
  const fields = Object.fromEntries(header.trim().split(/\s+/).map(word => word.split("=")));
  expect(fields).toMatchObject({ columns: "2", rows: "2", depth: "8", class: "DirectClass", matte: "True", compression: "None" });
  // Native MIFF omits all chromaticity fields when the white point's x is zero.
  if (name === "white-point" && expected[0] === 0) {
    for (const field of setters) expect(fields[field]).toBeUndefined();
  } else expect(fields[name]!.split(",").map(Number)).toEqual(expected);
  expect(Buffer.from(output.subarray(end + 1)).toString("hex")).toBe(pixels);
}

for (const name of setters) {
  it.each(coordinates)(`accepts ${name} geometry $value without changing pixels`, async ({ value, expected }) => {
    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    const result = await runConvertCli(["/in.png", `-${name}`, value, "-compress", "None", "-depth", "8", "/out.miff"], files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    checkMiff(files.get("/out.miff")!, name, expected);
  });

  it(`rejects malformed ${name} geometry without producing output`, async () => {
    const files = new Map<string, Uint8Array>([["/in.png", input]]);
    const result = await runConvertCli(["/in.png", `-${name}`, "invalid", "/out.miff"], files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(`invalid argument for option '-${name}'`);
    expect(files.has("/out.miff")).toBe(false);
  });
}

it("accepts coordinate geometry and rejects words through retained SafeFS", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  await writeFuseFile(filesystem, "/in.png", input);
  const args = ["/in.png", "-red-primary", "(0.64,0.33)", "-white-point", "0.64,0.33%", "-compress", "None", "-depth", "8", "/out.miff"];
  expect(await runMagickCli(args, { filesystem, cwd: "/" })).toEqual({ exitCode: 0, stdout: "", stderr: "" });
  const output = await readFuseFile(filesystem, "/out.miff");
  checkMiff(output, "red-primary", [0.64, 0.33]);
  checkMiff(output, "white-point", [0.64, 0.33]);
  const rejected = await runMagickCli(["/in.png", "-red-primary", "invalid", "/out.miff"], { filesystem, cwd: "/" });
  expect(rejected.exitCode).toBe(1);
  expect(await readFuseFile(filesystem, "/out.miff")).toEqual(output);
});
