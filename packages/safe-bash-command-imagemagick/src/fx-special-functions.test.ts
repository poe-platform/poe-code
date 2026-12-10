import { createMemoryFuseFileSystem, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCli, runConvertCliSync } from "./index.js";

// ImageMagick 7.1.2 Q16-HDRI: magick xc:gray -format '%[fx:EXPRESSION]' info:
const cases = [
  ["logtwo(8)", "3"], ["logtwo(0.5)", "-1"], ["isnan(logtwo(-1))", "1"],
  ["erf(0.5)", "0.5205"], ["erf(0)", "0"], ["erf(-0.5)", "-0.5205"],
  ["erf(2)", "0.995322"], ["erf(6)", "1"], ["erf(-10)", "-1"], ["erf(1e-10)", "1.12838e-10"],
  ["acosh(2)", "1.31696"], ["acosh(1)", "0"], ["isnan(acosh(0))", "1"],
  ["asinh(1)", "0.881374"], ["asinh(-1)", "-0.881374"], ["asinh(0)", "0"],
  ["atanh(0.5)", "0.549306"], ["atanh(-0.5)", "-0.549306"], ["isnan(atanh(2))", "1"],
  ["jinc(1)", "0.181192"], ["airy(1)", "0.0328305"], ["jinc(0)", "1"], ["airy(0)", "1"],
  ["jinc(-1)", "0.181192"], ["airy(-1)", "0.0328305"],
  ["jinc(2)", "-0.0676035"], ["airy(2)", "0.00457023"], ["jinc(1e-10)", "1"],
  ["alt(3)", "-1"], ["alt(2)", "1"], ["alt(0)", "1"], ["alt(-3.9)", "-1"],
  ["alt(-2.9)", "1"], ["alt(0.9)", "1"], ["alt(4294967297)", "-1"],
  ["drc(0.5,0.5)", "0.666667"], ["drc(0.25,0.75)", "0.571429"],
  ["drc(0,0.5)", "0"], ["drc(1,0.5)", "1"], ["drc(0.5,0)", "0.5"],
  ["Opaque", "1"], ["oPaQuE", "1"], ["Transparent", "0"],
  ["log(8)", "0.90309"], ["ln(8)", "2.07944"], ["cosh(1)", "1.54308"],
  ["tanh(1)", "0.761594"], ["j1(1)", "0.440051"], ["sinc(0.5)", "0.63662"],
];

for (const mode of ["buffered", "retained", "sync"] as const) {
  it.each(cases)(`${mode}: formats native FX %s`, async (expression, stdout) => {
    const args = ["xc:gray", "-format", `%[fx:${expression}]`, "info:"];
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = mode === "sync" ? runConvertCliSync(args, new Map())
      : await runConvertCli(args, mode === "retained" ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
    expect(result).toMatchObject({ exitCode: 0, stderr: "", stdout });
  });

  it.each([
    ["logtwo(u+1)", [0, 106, 188, 255]],
    ["erf(u)", [0, 92, 167, 215]],
    ["acosh(u+1)", [0, 203, 255, 255]],
    ["asinh(u)", [0, 83, 159, 225]],
    ["atanh(u/2)", [0, 43, 88, 140]],
    ["jinc(u)", [255, 222, 139, 46]],
    ["airy(u)", [255, 193, 75, 8]],
    ["(alt(i)+1)/2", [255, 0, 255, 0]],
    ["drc(u,0.5)", [0, 128, 204, 255]],
    ["Opaque", [255, 255, 255, 255]],
  ] as const)(`${mode}: applies native -fx %s to image pixels`, async (expression, values) => {
    const args = ["-size", "4x1", "gradient:black-white", "-fx", expression, "-depth", "8", "/out.png"];
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = mode === "sync" ? runConvertCliSync(args, files)
      : await runConvertCli(args, mode === "retained" ? { filesystem:filesystem, cwd: "/" } : files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const output = mode === "retained" ? await readFuseFile(filesystem, "/out.png") : files.get("/out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual(values.flatMap(value => [value, value, value, 255]));
  });
}

it.each([
  "logtwo()", "logtwo(1,2)", "erf()", "erf(1,2)", "acosh()", "acosh(1,2)",
  "asinh()", "asinh(1,2)", "atanh()", "atanh(1,2)", "jinc()", "jinc(1,2)",
  "airy()", "airy(1,2)", "alt()", "alt(1,2)", "drc()", "drc(1)", "drc(1,2,3)",
])("rejects invalid arity without replacing output: %s", expression => {
  const original = new Uint8Array([1, 2, 3]);
  const files = new Map([["/out.png", original]]);
  const result = runConvertCliSync(["xc:gray", "-fx", expression, "/out.png"], files);
  expect(result.exitCode).toBe(1);
  expect(result.stderr).toContain("arguments");
  expect(files.get("/out.png")).toEqual(original);
});
