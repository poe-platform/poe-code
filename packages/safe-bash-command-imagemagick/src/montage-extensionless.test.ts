import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast/portable";

import { runMontageCliSync } from "./index.js";

for (const generated of [false, true])
it.each(["plain", ".png", ".jpg", "plain.", ".hidden.png", "PNG:.png"])(`sync, generated=${generated}: writes %s using the filename or input format`, async target => {

  const files = new Map<string, Uint8Array>();
  if (!generated) for (const [name, rgb] of [["scan-04.ppm", [255, 0, 0]], ["scan-05.ppm", [0, 255, 0]]] as const) {
    const bytes = new Uint8Array([...new TextEncoder().encode("P6\n1 1\n255\n"), ...rgb]);
    files.set(name, bytes);

  }
  const args = [...(generated ? ["xc:red", "xc:blue"] : ["scan-04.ppm", "scan-05.ppm"]), "-tile", "2x1", "-geometry", "+0+0", target];

  const result = runMontageCliSync(args, files);

  const names = ([...files.keys()]).filter(name => !name.startsWith("scan-"));
  const png = target === ".hidden.png" || target === "PNG:.png";
  if (generated && !png) {
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("no encode delegate for this image format");
    expect(result.stderr).toContain("XC");
    expect(names).toEqual([]);
  } else {
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    const name = target.startsWith("PNG:") ? target.slice(4) : target;
    expect(names).toEqual([name]);
    const image = decodeImage(files.get(name)!);
    expect(image.format).toBe(png ? "png" : "ppm");
    expect([image.width, image.height]).toEqual([2, 1]);
    expect([...image.data]).toEqual(generated ? [255, 0, 0, 255, 0, 0, 255, 255] : [255, 0, 0, 255, 0, 255, 0, 255]);
  }
});
