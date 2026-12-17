import { createHash } from "node:crypto";
import { afterEach, expect, test, vi } from "vitest";
import * as pdf from "@poe-code/pdf-ast";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { renderSvgDocument } from "./index.js";

vi.mock("@poe-code/pdf-ast", async importOriginal => ({ ...await importOriginal<typeof pdf>() }));

const raster = (width: number, height = 1) => `<svg width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="#12345680"/><rect width="1" height="1" fill="red"/><rect x="1" width="1" height="1" fill="lime"/><rect x="2" width="1" height="1" fill="blue"/></svg>`;
const vector = '<svg width="8" height="8"><rect width="8" height="8" fill="red"/></svg>';
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

afterEach(() => vi.restoreAllMocks());

// Recorded from the original encoder: includes headers, lowercase pixels,
// 32-pixel line breaks, the trailing newline, and the complete document trailer.
test("preserves exact raster bytes at line and cooperative batch boundaries", async () => {
  const hashes = [];
  for (const width of [31, 32, 33, 1023, 1024, 1025, 2053]) {
    hashes.push([width, digest(await renderSvgDocument(raster(width), "ps"))]);
  }
  expect(hashes).toMatchInlineSnapshot(`
    [
      [
        31,
        "76863a518b7538cef646aaefe18e4445dc964013c15d2744dbd0350bc3a2805d",
      ],
      [
        32,
        "63f16ad9bb16edbc75a54384ed986e137f45c3ee3532f74c68d0011735d504e2",
      ],
      [
        33,
        "3420027e3c35c76c84435318b8c5fccc37f9b7af7e65f4021c2165b7bf9cea52",
      ],
      [
        1023,
        "8dd2b21d768c3333f59767bc1c4b60741f2387f65341b58c4f901f3b1d2f3a0d",
      ],
      [
        1024,
        "928ef8d12fbbd0c10f05f892b791ff169b201cc76f1c860c0fbe170c25f103b0",
      ],
      [
        1025,
        "8a61cf8579ba422243ab06183eee1819446dd891dd8e41c565ee4b603c36176e",
      ],
      [
        2053,
        "ba7f225efc4250e7c66654902061036121d8f584f6312f58c085e1dca4731959",
      ],
    ]
  `);
});

test("preserves exact PS and EPS bytes for mixed pages and vector-only documents", async () => {
  const hashes = [];
  for (const format of ["ps", "eps"] as const) {
    hashes.push([format, "mixed", digest(await renderSvgDocument([raster(35, 31), vector, raster(33, 2)], format))]);
    hashes.push([format, "vector", digest(await renderSvgDocument([vector, vector], format))]);
  }
  expect(hashes).toMatchInlineSnapshot(`
    [
      [
        "ps",
        "mixed",
        "a820b292dc49866c9aae7c3f2a8d5600acbe5c68c0275d2ff173a79ffa3ca68f",
      ],
      [
        "ps",
        "vector",
        "29308b427526395e4ee0dc548b6cff9e4fddb90748160a8d7cf21b04bd81a3d7",
      ],
      [
        "eps",
        "mixed",
        "d4cc4eba2d41464f2d9b381fd6cfacc79c9964d0c66c9a3b0175d0a352e953b1",
      ],
      [
        "eps",
        "vector",
        "60d543e4fa229864f4c870b3af490ff2dc0e94ea9da2dbce045d896389694029",
      ],
    ]
  `);
});

test("retains cancellation checkpoints during raster hex encoding", async () => {
  const controller = new AbortController();
  const reason = new Error("stop raster encoding");
  const render = pdf.renderDisplayListToBitmapSteps;
  let checkpoints = 0;
  vi.spyOn(pdf, "renderDisplayListToBitmapSteps").mockImplementation(function* (...args) {
    const bitmap = yield* render(...args);
    registerYieldCheckpoint(controller.signal, () => {
      if (++checkpoints === 2) controller.abort(reason);
    });
    return bitmap;
  });
  await expect(renderSvgDocument(raster(1025), "ps", { signal: controller.signal })).rejects.toBe(reason);
  expect(checkpoints).toBe(2);
});

test("retains raster pixel limits and errors from later pages", async () => {
  await expect(renderSvgDocument(raster(33), "ps", { maxPixels: 32 })).rejects.toThrow("SVG pixel limit exceeded");
  await expect(renderSvgDocument([raster(33), "<bad>"], "eps")).rejects.toThrow();
});
