import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

  it.each([false, true])(`sync: sequence evaluation scales the first page (reverse=%s)`, async reverse => {
    const files = new Map<string, Uint8Array>();

    const run = async (args: string[]) => runMagickCliSync(args, files);
    expect(await runMagickCli(["-size", "1x1", "xc:#2468ac", "-repage", "4x2+2+1", "PNG24:/small.png"], files)).toMatchObject({ exitCode: 0 });
    expect(await runMagickCli(["-size", "3x1", "xc:#b04c28", "-repage", "12x8+5+3", "PNG24:/wide.png"], files)).toMatchObject({ exitCode: 0 });

    const inputs = reverse ? ["/wide.png", "/small.png"] : ["/small.png", "/wide.png"];
    const result = await run([...inputs, "-evaluate-sequence", "Mean", "/out.png"]);
    expect(result, JSON.stringify(result)).toMatchObject({ exitCode: 0 });
    const output = decodeImage(files.get("/out.png")!);
    // Native ImageMagick 7: pixels stay fixed while CloneImage scales the first page.
    expect(output).toMatchObject({ width: 3, height: 1, virtualCanvas: reverse
      ? { width: 12, height: 8, x: 5, y: 3 }
      : { width: 12, height: 2, x: 6, y: 1 } });
    expect([...output.data]).toEqual([106, 90, 106, 255, 106, 90, 106, 255, 106, 90, 106, 255]);
  });
