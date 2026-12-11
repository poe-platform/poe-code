import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

  for (const operator of ["-write", "+write"]) {
    it.each(["info:report", "info:report.txt", "info:", "info:-"])(`sync ${operator} routes %s without changing pixels`, async destination => {
      const files = new Map<string, Uint8Array>();

      const args = ["-size", "3x2", "xc:red", "-format", "%wx%h", "-depth", "8", operator, destination, "-negate", "rgb:end.raw"];

      const result = runMagickCliSync(args, files);
      const target = destination.slice(5);
      const named = target !== "" && target !== "-";
      expect(result).toEqual({ exitCode: 0, stdout: named ? "" : "3x2", stderr: "" });
      if (named) expect(files.get(target)).toEqual(new TextEncoder().encode("3x2"));
      expect(files.get("end.raw")).toEqual(Uint8Array.from({ length: 18 }, (_, i) => i % 3 ? 255 : 0));
      expect([...files.keys()].sort()).toEqual((named ? [target, "end.raw"] : ["end.raw"]).sort());
    });
  }
