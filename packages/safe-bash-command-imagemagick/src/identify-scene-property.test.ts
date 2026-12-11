import { expect, it } from "vitest";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

  it(`sync: expands the default scene setting independently of the frame and list size`, async () => {
    const files = new Map<string, Uint8Array>();
    expect(runMagickCliSync(["-size", "3x2", "xc:red", "/photo.png"], files).exitCode).toBe(0);
    expect(runMagickCliSync(["-size", "3x2", "xc:red", "xc:blue", "/frames.gif"], files).exitCode).toBe(0);

    for (const [path, scenes, count] of [["/photo.png", [0], 1], ["/frames.gif", [0, 1], 2], ["/frames.gif[0]", [0], 1], ["/frames.gif[1]", [1], 1]] as const) {
      const args = ["-format", "%S|%s|%n|%%S|%S", path];
      let result;
      {
        result = runIdentifyCliSync(args, files);
      }
      expect(result).toEqual({ exitCode: 0, stdout: scenes.map(scene => `2147483647|${scene}|${count}|%S|2147483647`).join(""), stderr: "" });
    }
  });
