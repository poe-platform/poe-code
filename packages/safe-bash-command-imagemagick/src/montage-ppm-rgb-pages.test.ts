import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

for (const format of ["ppm", "rgb"] as const)
it.each(["plain", "numbered", "stdout"] as const)(`adjoins ${format} montage pages via sync: %s`, async target => {

  const files = new Map<string, Uint8Array>();
  const output = target === "stdout" ? `${format}:-` : `/sheet${target === "numbered" ? "-%02d" : ""}.${format}`;
  const args = ["-geometry", "1x1+0+0", "-tile", "1x1", "-depth", "8", "xc:red", "xc:blue", output];
  const chunks: Uint8Array[] = [];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stdout: "", stderr: "" });
    if (result.stdoutBytes) chunks.push(result.stdoutBytes);
  }

  const names = [...files.keys()].sort();
  const header = format === "ppm" ? [...new TextEncoder().encode("P6\n1 1\n255\n")] : [];
  const red = [...header, 255, 0, 0], blue = [...header, 0, 0, 255];
  const read = async (name: string) => Array.from(files.get(name)!);
  if (target === "stdout") {
    expect(names).toEqual([]);
    expect(chunks.flatMap(chunk => [...chunk])).toEqual([...red, ...blue]);
  } else if (target === "numbered") {
    expect(names).toEqual([`/sheet-00.${format}`, `/sheet-01.${format}`]);
    expect(await read(names[0]!)).toEqual(red);
    expect(await read(names[1]!)).toEqual(blue);
    expect(chunks).toEqual([]);
  } else {
    expect(names).toEqual([output]);
    expect(await read(output)).toEqual([...red, ...blue]);
    expect(chunks).toEqual([]);
  }
});
