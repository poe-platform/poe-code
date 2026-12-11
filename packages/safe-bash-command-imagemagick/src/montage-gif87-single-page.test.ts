import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const count of [1, 2])
for (const coder of ["gif87", "gif"])
it(`sync writes a single ${coder} page with ${count} tiles`, async () => {

  const args = [...["xc:red", "xc:blue"].slice(0, count), "-tile", `${count}x1`, "-geometry", "+0+0", `${coder}:-`];
  const chunks: Uint8Array[] = [];

  const result = runMontageCliSync(args, new Map());
  expect(result.stderr).toBe("");
  expect(result.exitCode).toBe(0);
  const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
  expect(new TextDecoder().decode(bytes.subarray(0, 6))).toBe(coder === "gif87" ? "GIF87a" : "GIF89a");
  const image = decodeImage(bytes, { animated: true });
  expect(image.width).toBe(count);
  expect(image.height).toBe(1);
  expect([...image.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255].slice(0, count * 4));
});
