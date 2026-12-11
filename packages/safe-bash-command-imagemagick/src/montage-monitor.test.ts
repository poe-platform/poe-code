import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

for (const source of ["generated", "files"] as const)

it.each([
  { options: ["-monitor"], monitored: true },
  { options: ["-monitor", "+monitor"], monitored: false },
  { options: ["+monitor", "-monitor"], monitored: true },
  { options: ["+monitor"], monitored: false },
  { options: [], monitored: false },
  { options: ["-monitor", "-quiet", "-regard-warnings"], monitored: true },
])(`keeps montage progress on stderr via sync, ${source}: $options`, async ({ options, monitored }) => {
  const paths = source === "files" ? ["/red.ppm", "/blue.ppm"] : ["xc:red", "xc:blue"];
  const files = new Map<string, Uint8Array>([
    ["/red.ppm", new TextEncoder().encode("P3\n1 1\n255\n255 0 0\n")],
    ["/blue.ppm", new TextEncoder().encode("P3\n1 1\n255\n0 0 255\n")]
  ]);
  const args = [...options, ...paths, "-tile", "2x1", "-geometry", "+0+0", "-format", "%w,%h:%[fx:1/3]\\n", "info:"];

  const expected = { exitCode: 0, stdout: "2,1:0.333333\n", stderr: monitored
    ? "mogrify image[red]: 0 of 2, 00% complete\rmogrify image[blue]: 1 of 2, 100% complete\r\n"
      + "tile image[red]: 0 of 2, 00% complete\rtile image[blue]: 1 of 2, 100% complete\r\n"
    : "" };
  if (source === "files") expected.stderr = expected.stderr.replaceAll("[red]", "[/red.ppm]").replaceAll("[blue]", "[/blue.ppm]");
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject(expected);
  }
});
