import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

// ImageMagick 7.1.2-35 Q16-HDRI float32 PFM reference samples.

it.each([
  { options: [], samples: [0.501960813999176, 0.250980406999588, 0.125490203499794] },
  { options: ["-gamma", "1"], samples: [0.501960813999176, 0.250980406999588, 0.125490203499794] },
  { options: ["-gamma", "2"], samples: [0.708491861820221, 0.5009794235229492, 0.3542459309101105] },
  { options: ["-channel", "R", "-gamma", "2"], samples: [0.708491861820221, 0.250980406999588, 0.125490203499794] },
  { options: ["-gamma", "2", "-gamma", "1"], samples: [0.708491861820221, 0.5009794235229492, 0.3542459309101105] },
])(`applies montage gamma to float32 samples via sync: $options`, async ({ options, samples }) => {
  const files = new Map<string, Uint8Array>();

  const args = ["xc:#804020", "-tile", "1x1", "-geometry", "+0+0", ...options, "pfm:-"];
  let output: Uint8Array;
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
    output = result.stdoutBytes!;
  }
  const bytes = Buffer.from(output);
  let offset = 0;
  for (let line = 0; line < 3; line++) offset = bytes.indexOf(10, offset) + 1;
  expect(bytes.subarray(0, offset).toString()).toBe("PF\n1 1\n1.0\n");
  expect(bytes.length - offset).toBe(12);
  expect([0, 1, 2].map(channel => bytes.readFloatBE(offset + channel * 4))).toEqual(samples.map(Math.fround));
});

it.each([
  { options: ["out.pfm", "-gamma"], error: "missing argument for -gamma" },
  { options: ["-gamma", "banana", "out.pfm"], error: "Invalid gamma: banana" },
])(`rejects invalid montage gamma via sync: $options`, async ({ options, error }) => {
  const original = new TextEncoder().encode("existing output");
  const files = new Map([["out.pfm", original]]);

  const args = ["xc:#804020", ...options];
  const result = runMontageCliSync(args, files);
  expect(result).toMatchObject({ exitCode: 1, stdout: "", stderr: `montage: ${error}\n` });
  expect(files.get("out.pfm")).toEqual(original);
});
