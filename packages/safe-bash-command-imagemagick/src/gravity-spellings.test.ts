import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  for (const setting of [["-gravity"], ["-set", "gravity"], ["-set", "option:gravity"]]) {
    it.each([
      ["South-East", true], ["South_East", true], ["sOuTh-eAsT", true], ["SouthEast", true],
      ["South East", false], ["South,East", false], ["South\tEast", false], ["South", false],
    ] as const)(`sync: ${setting.join(" ")} %s preserves native placement`, async (gravity, southeast) => {
      const args = ["xc:red", "xc:blue", "+append", "-background", "black", ...setting,
        gravity, "-extent", "4x2", "-depth", "8", "rgb:/out"];
      const files = new Map<string, Uint8Array>();

      let exitCode: number, stderr = "";
      {
        const result = runMagickCliSync(args, files);
        ({ exitCode, stderr } = result);
      }
      expect({ exitCode, stderr }).toEqual({ exitCode: 0, stderr: "" });
      const output = files.get("/out")!;
      expect(Buffer.from(output).toString("hex")).toBe(southeast
        ? "000000000000000000000000000000000000ff00000000ff"
        : "000000000000000000000000000000ff00000000ff000000");
    });
  }
