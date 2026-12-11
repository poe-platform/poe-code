import { expect, it } from "vitest";
import { encodeImage } from "@poe-code/image-ast/portable";

import { runMagickCliSync } from "./index.js";

// ImageMagick 7.1.2-35 retains these scalar properties but removes comments.

  for (const montage of [false, true]) {
    it.each([
      { key: "label", value: "label123", strip: true },
      { key: "caption", value: "caption123", strip: true },
      { key: "custom", value: "abc", strip: true },
      { key: "comment", value: "comment123", strip: true },
      { key: "label", value: "label123", strip: false }
    ])(`handles $key with strip=$strip (sync, montage=${montage})`, async ({ key, value, strip }) => {
      const files = new Map<string, Uint8Array>();
      if (montage) files.set("/input.png", encodeImage({
        width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "png",
        space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false,
        properties: { [key]: value }
      }, { format: "png" }).data);
      const args = [
        ...(montage ? ["montage", "/input.png"] : ["xc:red", "-set", key, value]),
        ...(strip ? ["-strip"] : []), "-format", `%[${key}]`,
        ...(montage ? ["-identify", "/out.png"] : ["info:"])
      ];

      const result = runMagickCliSync(args, files);
      expect({ ...result, stdout: result.stdout, stderr: result.stderr })
        .toEqual({
          exitCode: 0,
          stdout: key === "comment" && strip ? "" : value,
          stderr: key === "comment" && strip && !montage ? "magick: unknown image property '%[comment]'\n" : ""
        });
    });
  }
