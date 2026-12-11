import { expect, it } from "vitest";

import { runCompositeCliSync } from "./index.js";

  for (const position of ["none", "first", "second", "both"] as const) {
    it(`sync: composite publishes ${position} intermediate writes before combining inputs`, async () => {
      const encode = (text: string) => new TextEncoder().encode(text);
      const files = new Map([
        ["/a.ppm", encode("P3\n3 1\n255\n10 20 30 40 50 60 70 80 90\n")],
        ["/b.ppm", encode("P3\n3 1\n255\n101 111 121 131 141 151 161 171 181\n")],
        ["/out.raw", encode("KEEP")], ["/side.raw", encode("KEEP")],
      ]);

      const args = ["-compose", "CopyRed", "/a.ppm",
        ...(position === "first" || position === "both" ? ["-write", "rgb:/side.raw"] : []),
        "/b.ppm", ...(position === "second" || position === "both" ? ["-write", "rgb:/side.raw"] : []), "rgb:/out.raw"];

      const result = runCompositeCliSync(args, files);
      expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
      for (const [path, expected] of [["/out.raw", "0a6f79288d9746abb5"], ["/side.raw", position === "none" ? "4b454550"
        : position === "first" ? "0a141e28323c46505a" : "0a141e28323c46505a656f79838d97a1abb5"]] as const) {
        const output = files.get(path)!;
        expect(Buffer.from(output).toString("hex"), path).toBe(expected);
      }
    });
  }

  it(`sync: composite rejects -write without a destination`, async () => {
    const args = ["xc:red", "xc:blue", "-write"];

    const result = runCompositeCliSync(args, new Map());
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "composite: missing argument '-write'\n" });
  });
