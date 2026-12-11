import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runCompareCliSync, runConvertCli } from "./index.js";

  it(`sync compare reserves the last filename for output and counts input frames`, async () => {
    const files = new Map<string, Uint8Array>();
    for (const [name, color] of [["a", "red"], ["b", "blue"]]) {
      expect((await runConvertCli(["-size", "2x1", `xc:${color}`, `/${name}.png`], files)).exitCode).toBe(0);
    }
    expect((await runConvertCli(["/a.png", "/b.png", "/pair.gif"], files)).exitCode).toBe(0);

    const run = (args: string[]) => runCompareCliSync(args, files);
    const original = files.get("/b.png")!.slice();
    expect(await run(["/a.png", "/b.png"])).toEqual({
      exitCode: 2, stdout: "", stderr: "compare: missing an image filename\n"
    });
    expect(files.get("/b.png")).toEqual(original);
    const explicit = await run(["/a.png", "/b.png", "null:"]);
    expect(explicit.exitCode).toBe(1);
    const frames = await run(["/pair.gif[0]", "/pair.gif[1]", "/expected.png"]);
    expect(frames).toEqual({ exitCode: 1, stdout: "", stderr: "53509.1 (0.816497)" });
    expect(await run(["/pair.gif", "/out.png"])).toEqual(frames);
    const output = files.get("/out.png")!;
    const expected = files.get("/expected.png")!;
    expect(decodeImage(output)).toEqual(decodeImage(expected));
    expect(await run(["/pair.gif[0]", "null:"])).toEqual({
      exitCode: 2, stdout: "", stderr: "compare: missing an image filename\n"
    });
  });
