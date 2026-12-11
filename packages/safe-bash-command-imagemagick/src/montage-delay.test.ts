import { decodeImage } from "@poe-code/image-ast";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

  // ImageMagick 7.1.2-35: durations in milliseconds; default loop/disposal and pixels stay unchanged.
  for (const destination of ["gif:-", "/sheet.gif"])
  it.each([
    { options: [], duration: 0 },
    { options: ["-delay", "7"], duration: 70 },
    { options: ["-delay", "15x50"], duration: 300 },
    { options: ["-delay", "7", "+delay"], duration: 0 }
  ])(`sets GIF page timing via sync to ${destination}: $options`, async ({ options, duration }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:red", "xc:blue", "-tile", "1x1", "-geometry", "+0+0", ...options, destination];
    let bytes: Uint8Array;
    {
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      bytes = destination === "gif:-" ? result.stdoutBytes!
        : files.get(destination)!;
    }
    const image = decodeImage(bytes, { animated: true });
    expect(image.delay).toEqual([duration, duration]);
    expect(image.loop).toBe(0);
    for (const page of [0, 1]) expect(decodeImage(bytes, { page, coalesce: false }).disposal).toBe(0);
    expect([...image.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
  });

  it.each([{ values: [] }, { values: ["bogus"] }, { values: ["12xbogus"] }])(`rejects invalid delay without overwriting output via sync: $values`, async ({ values }) => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map([["/sheet.gif", keep]]);

    const args = ["xc:red", "/sheet.gif", "-delay", ...values];
    const result = runMontageCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(values.length ? "invalid argument for option '-delay'" : "missing argument for -delay");
    expect(result.stdoutBytes).toBeUndefined();
    expect(files.get("/sheet.gif")).toEqual(keep);
  });
