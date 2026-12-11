import { expect, it } from "vitest";

import { runMagickCliSync } from "./index.js";

const fixtures = [
  ["a.ppm", "P3\n2 1\n255\n13 30 79 235 153 61\n"],
  ["b.ppm", "P3\n2 1\n255\n52 73 91 114 137 180\n"],
  ["c.ppm", "P3\n1 2\n255\n52 73 91 114 137 180\n"]
] as const;

  it.each([
    { count: 1, format: "%[label]", options: [], output: "", warnings: ["%[label]"] },
    { count: 2, format: "%[label]", options: [], output: "", warnings: ["%[label]"] },
    { count: 3, format: "%[label]", options: [], output: "", warnings: ["%[label]"] },
    { count: 3, format: "%[label]", options: ["-quiet"], output: "", warnings: [] },
    { count: 3, format: "%[label]", options: ["-set", "label", "caption"], output: "captioncaptioncaption", warnings: [] },
    { count: 3, format: "%[label]|%w\n", options: [], output: "|2\n|2\n|1\n", warnings: ["%[label]"] },
    { count: 3, format: "%a", options: [], output: "", warnings: ["%a"] },
    { count: 1, format: "%[label]%[comment]", options: [], output: "", warnings: ["%[label]", "%[comment]"] },
    { count: 2, format: "%[label]%[comment]", options: [], output: "", warnings: ["%[label]", "%[comment]", "%[comment]"] }
  ])(`reports missing INFO properties without changing output (sync): $count, $format, $options`, async ({ count, format, options, output, warnings }) => {
    const files = new Map<string, Uint8Array>(fixtures.map(([name, data]) => [name, new TextEncoder().encode(data)]));

    files.set("out", new TextEncoder().encode("KEEP"));

    const args = [...fixtures.slice(0, count).map(([name]) => name), ...options, "-format", format, "info:out"];
    let result;
    {
      result = runMagickCliSync(args, files);
    }
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: warnings.map(token => `magick: unknown image property '${token}'\n`).join("") });
    expect(new TextDecoder().decode(files.get("out"))).toBe(output);
  });
