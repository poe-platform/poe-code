import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";

import { runConvertCli, runConvertCliSync } from "./index.js";

  it.each([
    { options: [], disposal: "Undefined" },
    { options: ["-layers", "OptimizeFrame"], disposal: "None" },
    { options: ["-layers", "Optimize"], disposal: "None" },
    { options: ["-coalesce", "-layers", "OptimizeFrame"], disposal: "None" },
  ].flatMap(test => [undefined, "Background", "Previous"].map(inputDisposal => ({ ...test, inputDisposal }))))(`reports native inline frame disposal (sync, $options, $inputDisposal)`, async ({ options, disposal, inputDisposal }) => {
    const args = ["xc:red", "(", ...(inputDisposal ? ["-dispose", inputDisposal] : []), "xc:blue", ")", ...options, "-format", "%wx%h %g %D;", "info:-"];

    const result = runConvertCliSync(args, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`1x1 1x1+0+0 ${disposal};1x1 1x1+0+0 ${options.length ? disposal : inputDisposal ?? disposal};`);
  });

for (const mode of ["buffered", "retained"]) {
  it.each(["OptimizeFrame", "Optimize"])(`preserves opaque pixels (${mode}, %s)`, async operation => {
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const result = await runConvertCli(["xc:red", "xc:blue", "-layers", operation, "-depth", "8", "rgba:-"],
      mode === "retained" ? { filesystem: (fixtureFs1), cwd: "/" } : new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdoutBytes).toEqual(new Uint8Array([255, 0, 0, 255, 0, 0, 255, 255]));
  });
}

  it.each([
    { operation: "OptimizeFrame", inputDisposal: "Background", firstSize: "1x1", offset: 0, disposal: "None", secondSize: "1x1" },
    { operation: "OptimizeFrame", inputDisposal: "None", firstSize: "1x1", offset: 0, disposal: "None", secondSize: "1x1" },
    { operation: "Optimize", inputDisposal: "Background", firstSize: "3x2", offset: 0, disposal: "None", secondSize: "1x1" },
    { operation: "Optimize", inputDisposal: "Background", firstSize: "3x2", offset: 1, disposal: "Previous", secondSize: "3x2" },
    { operation: "Optimize", inputDisposal: "None", firstSize: "3x2", offset: 1, disposal: "None", secondSize: "1x1" },
  ])(`recomputes first-frame disposal for inline pixels (sync, $operation, $inputDisposal, offset=$offset)`, async ({ operation, inputDisposal, firstSize, offset, disposal, secondSize }) => {
    const args = ["-size", "1x1", "(", "xc:red", "-repage", "3x2+0+0", "-set", "dispose", inputDisposal, ")",
      "(", "xc:blue", "-repage", `3x2+${offset}+0`, ")", "-layers", operation, "-format", "%wx%h %g %D;", "info:"];

    const result = runConvertCliSync(args, new Map());
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(`${firstSize} 3x2+0+0 ${disposal};${secondSize} 3x2+${secondSize === "1x1" ? offset : 0}+0 ${disposal};`);
  });
