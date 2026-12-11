import { expect, it } from "vitest";

import { runConvertCliSync } from "./index.js";

  it.each([
    ["R", 255], ["RGB", 255], ["A", 0], ["default", 0],
  ] as const)(`sync honors %s channels when optimizing transparency`, async (channel, alpha) => {
    const files = new Map<string, Uint8Array>();

    const args = ["xc:#1a3b52", "xc:#1a3b52",
      ...(channel === "default" ? [] : ["-channel", channel]),
      "-layers", "OptimizeTransparency", "+channel", "-depth", "8", "rgba:out.rgba"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const bytes = files.get("out.rgba")!;
    expect([...bytes]).toEqual([26, 59, 82, 255, 26, 59, 82, alpha]);
  });
