import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMagickCliSync } from "./index.js";

  it.each(["center", "south"])(`sync: accepts bare annotation geometry with %s gravity`, async gravity => {
    const images = [];
    for (const geometry of ["+0+0", "0x0", "0", "0,0"]) {
      const args = ["-size", "200x100", "xc:white", "-fill", "black", "-pointsize", "24", "-gravity", gravity, "-annotate", geometry, "Hello", "out.png"];
      const files = new Map<string, Uint8Array>();

      const result = runMagickCliSync(args, files);
      expect(result, geometry).toMatchObject({ exitCode: 0, stderr: "" });
      const image = decodeImage(files.get("out.png")!);
      expect([image.width, image.height]).toEqual([200, 100]);
      expect(image.data.some((value, index) => index % 4 !== 3 && value < 255)).toBe(true);
      images.push(image);
    }
    for (const image of images.slice(1)) expect(image).toEqual(images[0]);
  });
