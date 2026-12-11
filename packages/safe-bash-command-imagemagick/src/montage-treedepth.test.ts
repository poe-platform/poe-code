import { createHash } from "node:crypto";

import { expect, it } from "vitest";
import { runMontageCliSync } from "./index.js";

// Complete RGB8 rasters from ImageMagick 7.1.2-35 Q16-HDRI.

  it.each([
    { options: ["-treedepth", "2", "-colors", "12"], colors: 12, hash: "8e9eb505df6cc2b556387a336acfde3c6c8844da4031b17ab9b31ea7bfd1f915" },
    { options: ["-treedepth", "8", "-colors", "12"], colors: 12, hash: "8e9eb505df6cc2b556387a336acfde3c6c8844da4031b17ab9b31ea7bfd1f915" },
    { options: ["-treedepth", "2"], colors: 512, hash: "2ccee45765af113e5bc0e0853166cc3f190c87c23fc4b67ad3eafa45c644280d" },
    { options: [], colors: 512, hash: "2ccee45765af113e5bc0e0853166cc3f190c87c23fc4b67ad3eafa45c644280d" },
  ])(`sync: matches native montage pixels for $options`, async ({ options, colors, hash }) => {
    const pixels = Uint8Array.from({ length: 32 * 16 * 3 }, (_, index) => {
      const x = Math.floor(index / 3) % 32, y = Math.floor(index / 96);
      return [(x * 17) % 256, (x * 11 + y * 43) % 256, (255 - x * 13) % 256][index % 3]!;
    });
    const source = Buffer.concat([Buffer.from("P6\n32 16\n255\n"), pixels]);

    const args = ["/in.ppm", ...options, "-tile", "1x1", "-geometry", "+0+0", "-depth", "8", "rgb:-"];
    let output: Uint8Array;
    {
      const files = new Map([["/in.ppm", source]]);
      const result = runMontageCliSync(args, files);
      expect(result).toMatchObject({ exitCode: 0, stderr: "" });
      output = result.stdoutBytes!;
    }
    expect(output).toHaveLength(1536);
    expect(createHash("sha256").update(output).digest("hex")).toBe(hash);
    expect(new Set(Array.from({ length: 512 }, (_, index) => output.slice(index * 3, index * 3 + 3).join(","))).size).toBe(colors);
  });
