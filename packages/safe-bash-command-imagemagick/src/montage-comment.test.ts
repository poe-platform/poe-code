import { createMemoryFuseFileSystem, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 accepts input comments without copying them to the sheet.

  it.each([
    ["-comment", "proof", "xc:red"],
    ["xc:red", "-comment", "proof"],
    ["+comment", "xc:red"],
    ["xc:red", "+comment"],
    ["-comment", "proof", "+comment", "xc:red"],
    ["-comment", "", "xc:red"],
    ["-comment", "-label", "xc:red"],
    ["xc:red"],
  ])(`sync accepts montage input comments: %j`, async (...inputs) => {
    const args = ["-geometry", "1x1+0+0", "-tile", "x1", ...inputs, "png:-"];
    const files = new Map<string, Uint8Array>();

    const chunks: Uint8Array[] = [];

    const result = runMontageCliSync(args, files);
    expect(result.stderr).toBe("");
    expect(result.exitCode).toBe(0);
    const bytes = "stdoutBytes" in result && result.stdoutBytes instanceof Uint8Array ? result.stdoutBytes! : Buffer.concat(chunks);
    expect(decodeImage(bytes)).toMatchObject({ width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255) });
    const types: string[] = [];
    for (let offset = 8; offset < bytes.length;) {
      const view = new DataView(bytes.buffer, bytes.byteOffset + offset);
      types.push(new TextDecoder().decode(bytes.subarray(offset + 4, offset + 8)));
      offset += view.getUint32(0) + 12;
    }
    for (const type of ["pHYs", "tEXt", "zTXt", "iTXt"]) expect(types).not.toContain(type);
  });

  it(`sync rejects a missing montage comment argument`, async () => {
    const args = ["xc:red", "-comment"];
    const files = new Map<string, Uint8Array>();
    const filesystem = createMemoryFuseFileSystem();
    onTestFinished(() => filesystem.destroy());
    const result = runMontageCliSync(args, files);
    expect(result).toEqual({ exitCode: 1, stdout: "", stderr: "montage: missing argument for -comment\n" });
    expect(files.size).toBe(0);
    expect(await readFuseDirectory(filesystem, "/")).toEqual([]);
  });
