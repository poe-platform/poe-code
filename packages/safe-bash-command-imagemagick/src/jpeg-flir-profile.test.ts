import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";

import { readImageMetadata } from "@poe-code/image-ast/portable";
import { runMagickCliSync } from "./index.js";

// ExifTool t/images/FLIR.jpg at 3d7a0538324e9b04aa8930201b007009491321d2.
const input = readFileSync(new URL("./fixtures/image-ast/jpeg-flir.jpg", import.meta.url));
const profile = Uint8Array.from(input.subarray(3190, 7089));

  it(`preserves FLIR APP1 bytes and honors explicit profile removal (sync)`, async () => {
    expect(createHash("sha256").update(input).digest("hex")).toBe("3e217e288a21ac765cfe0e4f072e98efc84310bc574464a64a41e6a6ae1a90b9");
    expect(createHash("sha256").update(profile).digest("hex")).toBe("b58a38ca427a21c9b6dee73e680c587538537ffb3a190b9354afc3b4b762bf7a");
    const files = new Map<string, Uint8Array>([["/input.jpg", input]]);

    const run = async (args: string[]) => {
      return runMagickCliSync(args, files);
    };
    const read = async (name: string) => files.get(name)!;
    for (const ping of [false, true]) {
      expect(await run(["identify", ...(ping ? ["-ping"] : []), "-format", "%[profiles]", "/input.jpg"]))
        .toMatchObject({ exitCode: 0, stdout: "app1,exif", stderr: "" });
    }
    expect((await run(["identify", "-verbose", "/input.jpg"])).stdout).toContain("Profile-app1: 3899 bytes");
    for (const format of ["jpg", "png"]) {
      for (const options of [[], ["-resize", "16x16"], ["-auto-orient"], ["-flip"], ["+profile", "exif"]]) {
        expect(await run(["/input.jpg", ...options, `/output.${format}`])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(readImageMetadata(await read(`/output.${format}`)).app1).toEqual(profile);
        expect(await run([`/output.${format}`, "/roundtrip.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(readImageMetadata(await read("/roundtrip.jpg")).app1).toEqual(profile);
      }
      for (const source of ["/input.jpg", `/output.${format}`]) for (const options of [["-strip"], ["+profile", "app1"], ["+profile", "*"], ["-thumbnail", "4x4"]]) {
        expect(await run([source, ...options, `/removed.${format}`])).toMatchObject({ exitCode: 0, stderr: "" });
        expect(readImageMetadata(await read(`/removed.${format}`)).app1?.length, `${format} ${options.join(" ")}`).toBeUndefined();
      }
    }
    for (const [name, control, profiles] of [
      ["without-flir", Buffer.concat([input.subarray(0, 3186), input.subarray(7089)]), "exif"],
      ["without-exif", Buffer.concat([input.subarray(0, 20), input.subarray(3186)]), "app1"]
    ] as const) {
      files.set(`/${name}.jpg`, control);

      expect(await run(["identify", "-format", "%[profiles]", `/${name}.jpg`])).toMatchObject({ exitCode: 0, stdout: profiles });
      expect(await run([`/${name}.jpg`, "/control.jpg"])).toMatchObject({ exitCode: 0, stderr: "" });
      expect(readImageMetadata(await read("/control.jpg")).app1).toEqual(name === "without-flir" ? undefined : profile);
    }
  });
