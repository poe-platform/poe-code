import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runCompareCliSync } from "./index.js";

import fixtures from "./compare-profile-fixtures.json" with { type: "json" };

const profile = Uint8Array.from(Buffer.from(fixtures["srgb.icc"], "base64"));
const cases = [
  ["plain.png", "edit.png"],
  ["-profile", "srgb.icc", "plain.png", "edit.png"],
  ["(", "plain.png", "-profile", "srgb.icc", ")", "edit.png"],
  ["plain.png", "edit.png", "-profile", "srgb.icc"],
];

{

  const run = async (inputs: string[]) => {
    const original = new TextEncoder().encode("KEEP");
    const files = new Map(Object.entries(fixtures).map(([name, bytes]) => [name, Uint8Array.from(Buffer.from(bytes, "base64"))]));
    files.set("diff.png", original);
    files.set("invalid.icc", Uint8Array.of(1, 2, 3));

    const args = ["-metric", "RMSE", ...inputs, "diff.png"];
    const stdout = "", stderr = "";

    const result = runCompareCliSync(args, files);
    return { exitCode: result.exitCode, stdout: typeof result.stdout === "string" ? result.stdout : stdout,
      stderr: typeof result.stderr === "string" ? result.stderr : stderr,
      output: files.get("diff.png")!, original };
  };
  for (const inputs of cases) {
    it(`sync compare attaches a profile: ${inputs.join(" ")}`, async () => {
      const result = await run(inputs);
      expect(result.exitCode, result.stderr).toBe(1);
      expect(result.stderr.trim()).toBe("10564.6 (0.161206)");
      expect(result.stdout).toBe("");
      const image = decodeImage(result.output);
      expect(image.icc).toEqual(inputs.includes("-profile") ? profile : undefined);
      const baseline = decodeImage((await run(cases[0]!)).output);
      expect(image.data).toEqual(baseline.data);
    });
  }
  for (const options of [["-profile"], ["-profile", "missing.icc"], ["-profile", "invalid.icc"]]) {
    it(`sync compare preserves output for ${options.join(" ")}`, async () => {
      const result = await run(["plain.png", "edit.png", ...options]);
      expect(result.exitCode).toBe(2);
      expect(result.output).toEqual(result.original);
    });
  }

}
