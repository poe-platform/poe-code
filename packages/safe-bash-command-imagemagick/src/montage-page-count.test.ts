import { expect, it } from "vitest";

import { runMontageCliSync } from "./index.js";

  for (const source of ["generated", "files"] as const) {
    for (const target of ["info:-", "info:/pages.txt"]) {
      it.each([
        { count: 1, tile: "1x1", expected: "0/1/1;" },
        { count: 2, tile: "1x1", expected: "0/2/2;1/2/2;" },
        { count: 3, tile: "2x1", expected: "0/2/2;1/2/2;" },
        { count: 2, tile: "2x1", expected: "0/1/1;" }
      ])(`sync counts montage pages from ${source} to ${target}: $count tiles in $tile`, async ({ count, tile, expected }) => {

        const files = new Map<string, Uint8Array>();
        const colors = ["255 0 0", "0 0 255", "0 255 0"];
        const inputs = source === "generated" ? ["xc:red", "xc:blue", "xc:lime"].slice(0, count)
          : colors.slice(0, count).map((_, index) => `/tile${index}.ppm`);
        if (source === "files") for (const [index, path] of inputs.entries()) {
          const bytes = new TextEncoder().encode(`P3\n1 1\n255\n${colors[index]}\n`);
          files.set(path, bytes);

        }
        const args = ["-geometry", "+0+0", "-tile", "1x1", "-tile", tile,
          ...inputs, "-format", "%s/%n/%[fx:n];", target];

        const result = runMontageCliSync(args, files);
        const fileOutput = target === "info:/pages.txt";
        expect(result).toEqual({ exitCode: 0, stdout: fileOutput ? "" : expected, stderr: "" });
        if (fileOutput) expect(new TextDecoder().decode(files.get("/pages.txt"))).toBe(expected);
        const paths = [...files.keys()];
        expect(paths.sort()).toEqual([...(source === "files" ? inputs : []), ...(fileOutput ? ["/pages.txt"] : [])].sort());
      });
    }
  }
