import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

for (const coder of ["gif", "gif87"])
it.each([
  { inputs: ["xc:red"], tile: "1x1", pages: 1 },
  { inputs: ["xc:red", "xc:blue"], tile: "2x1", pages: 1 },
  { inputs: ["xc:red", "xc:blue"], tile: "1x1", pages: 2 }
].filter(test => coder === "gif" || test.pages === 1))(`writes default GIF control metadata via sync with ${coder}: $inputs $tile`, async ({ inputs, tile, pages }) => {

  const args = [...inputs, "-tile", tile, "-geometry", "+0+0", `${coder}:-`];
  let bytes: Uint8Array;
  {
    const files = new Map<string, Uint8Array>();
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    bytes = result.stdoutBytes!;
  }
  const buffer = Buffer.from(bytes);
  expect(buffer.subarray(0, 6).toString()).toBe(coder === "gif" ? "GIF89a" : "GIF87a");
  // Check the extension itself: a reader's default delay can conceal its absence.
  let control = buffer.indexOf(Buffer.from([33, 249, 4]));
  if (coder === "gif87") expect(control).toBe(-1);
  else {
    for (let page = 0; page < pages; page++) {
      expect(control).toBeGreaterThanOrEqual(0);
      expect([...buffer.subarray(control, control + 6)]).toEqual([33, 249, 4, 0, 0, 0]);
      control = buffer.indexOf(Buffer.from([33, 249, 4]), control + 8);
    }
    expect(control).toBe(-1);
  }
  const image = decodeImage(bytes, { animated: true });
  expect(buffer.includes(Buffer.from("NETSCAPE2.0"))).toBe(coder === "gif" && pages > 1);
  if (coder === "gif" && pages > 1) expect(image.loop).toBe(0);
  if (coder === "gif") expect(image.delay).toEqual(Array(pages).fill(0));
  expect(image.width).toBe(tile === "2x1" ? 2 : 1);
  expect([...image.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255].slice(0, inputs.length * 4));
});
