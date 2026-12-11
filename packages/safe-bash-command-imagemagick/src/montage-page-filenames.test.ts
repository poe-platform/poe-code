import { createMemoryFuseFileSystem, mkdirFusePath } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMontageCliSync } from "./index.js";

for (const directory of ["", "album.v1/"])
it.each([
  { output: ".sheet", columns: 1, names: ["-0", "-1"] },
  { output: "sheet.", columns: 1, names: ["sheet-0", "sheet-1"] },
  { output: ".hidden.png", columns: 1, names: [".hidden-0.png", ".hidden-1.png"] },
  { output: "page-%02d.png", columns: 1, names: ["page-00.png", "page-01.png"] },
  { output: "sheet", columns: 1, names: ["sheet-0", "sheet-1"] },
  { output: ".sheet", columns: 2, names: [".sheet"] },
  { output: "sheet.", columns: 2, names: ["sheet."] },
])(`matches native montage page filenames via sync in '${directory}': $output, $columns columns`, async ({ output, columns, names }) => {
  const fs = createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const files = new Map<string, Uint8Array>();
  if (directory) await mkdirFusePath(fs, `/${directory}`);
  const args = ["xc:red", "xc:blue", "-tile", `${columns}x1`, "-geometry", "+0+0", `${output.endsWith(".png") ? "" : "PNG:"}${directory}${output}`];
  {
    const result = runMontageCliSync(args, files);
    expect(result).toMatchObject({ exitCode: 0, stderr: "" });
  }

  const actualNames = [...files.keys()];
  expect(actualNames.sort()).toEqual(names.map(name => `${directory}${name}`).sort());
  for (const [page, name] of names.entries()) {
    const bytes = files.get(`${directory}${name}`)!;
    expect([...bytes.slice(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const image = decodeImage(bytes);
    expect([image.width, image.height]).toEqual([columns, 1]);
    // Native ImageMagick 7.1.2-35 Q16-HDRI: red then blue, with unchanged single-page pixels.
    expect(Buffer.from(image.data).toString("hex")).toBe(columns === 2 ? "ff0000ff0000ffff" : page === 0 ? "ff0000ff" : "0000ffff");
  }
});
