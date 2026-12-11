import { expect, it } from "vitest";

import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const geometry of ["1x1+0+0", "+0+0"])
it.each([
  { spacer: "null:", border: 1, rows: ["KKKYYYKKK", "KRKYYYKBK", "KKKYYYKKK"] },
  { spacer: "xc:none", border: 1, rows: ["KKKKKKKKK", "KRKKKKKBK", "KKKKKKKKK"] },
  { spacer: "null:", border: 0, rows: ["RYB"] }
])(`reserves empty null montage cells via sync, ${geometry}: $spacer, border $border`, async ({ spacer, border, rows }) => {

  const files = new Map<string, Uint8Array>();
  const args = ["-background", "white", "-geometry", geometry, "-tile", "3x", "-background", "yellow",
    "-bordercolor", "black", "-border", String(border), "xc:red", spacer, "xc:blue", "/sheet.png"];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }
  const actual = files.get("/sheet.png")!;
  const colors: Record<string, number[]> = { K: [0, 0, 0, 255], R: [255, 0, 0, 255], B: [0, 0, 255, 255], Y: [255, 255, 0, 255] };
  // Native ImageMagick 7 leaves null cells empty, including their border area.
  const image = decodeImage(actual);
  expect([image.width, image.height]).toEqual([rows[0]!.length, rows.length]);
  expect(Array.from(image.data)).toEqual([...rows.join("")].flatMap(pixel => colors[pixel]!));
});
