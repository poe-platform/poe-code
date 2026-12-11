import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

  for (const target of ["gif:-", "/sheet.gif"])
  it.each([
    { options: [], disposal: 0 },
    { options: ["-dispose", "Background"], disposal: 2 },
    { options: ["-dispose", "Previous"], disposal: 3 },
    { options: ["-dispose", "None"], disposal: 1 },
    { options: ["-dispose", "Undefined"], disposal: 0 },
    { options: ["-dispose", "2"], disposal: 2 },
    { options: ["-dispose", "pReViOuS"], disposal: 3 },
    { options: ["-dispose", "Background", "+dispose"], disposal: 0 },
    { options: ["-dispose", "Background", "-dispose", "Previous"], disposal: 3 }
  ])(`sync writes disposal $disposal on every GIF montage page to ${target}`, async ({ options, disposal }) => {

    const files = new Map<string, Uint8Array>();
    const args = ["xc:red", "xc:blue", "-tile", "1x1", "-geometry", "+0+0", ...options, target];
    const chunks: Uint8Array[] = [];

    const result = runMontageCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const output = target !== "gif:-"
      ? files.get(target)!
      : "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes : Buffer.concat(chunks);
    const image = decodeImage(output, { animated: true });
    expect(image).toMatchObject({ width: 1, height: 2, pages: 2, pageHeight: 1, delay: [0, 0], loop: 0 });
    for (const page of [0, 1]) expect(decodeImage(output, { page, coalesce: false }).disposal).toBe(disposal);
    expect([...image.data]).toEqual([255, 0, 0, 255, 0, 0, 255, 255]);
  });

  it.each([
    { options: ["-dispose"], error: "missing argument for -dispose" },
    { options: ["-dispose", "invalid", "/sheet.gif"], error: "unrecognized dispose method '-dispose' 'invalid'" }
  ])(`sync rejects invalid disposal without replacing output: $options`, async ({ options, error }) => {
    const original = new Uint8Array([1, 2, 3]);

    const files = new Map([["/sheet.gif", original]]);

    const args = ["xc:red", ...options];
    const result = runMontageCliSync(args, files);
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
    expect(files.get("/sheet.gif")).toEqual(original);
  });
