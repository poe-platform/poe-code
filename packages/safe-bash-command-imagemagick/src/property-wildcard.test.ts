import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runMagickCli, runMagickCliSync } from "./index.js";

  it(`expands wildcard properties into sorted, terminated key=value lines through sync`, async () => {
    const input = await sharp({ create: { width: 3, height: 2, channels: 3, background: "#c8591e" } }).png().toBuffer();

    const files = new Map([["/in.png", input], ["/out.png", new TextEncoder().encode("keep")]]);
    const args = ["/in.png", "-set", "notebook", "second", "-set", "note", "original", "-set", "noise", "literal %%w",
      "-set", "label", "%[not*]|%[NO?E]|%[no[t]*]|<%[zz*]>|<%[wid*]>|%[note]|%[noi*]", "/out.png"];
    {
      expect(runMagickCliSync(args, files))
        .toEqual({ exitCode: 0, stdout: "", stderr: "" });
    }
    const output = files.get("/out.png")!;
    expect((await sharp(output).metadata()).properties?.label)
      .toBe("note=original\nnotebook=second\n|note=original\n|note=original\nnotebook=second\n|<>|<>|original|noise=literal %w\n");
    expect(await sharp(output).removeAlpha().raw().toBuffer()).toEqual(await sharp(input).removeAlpha().raw().toBuffer());
    const identify = ["identify", "-format", "%[not*]|<%[zz*]>", "/out.png"];
    expect(await runMagickCli(identify, files))
      .toEqual({ exitCode: 0, stdout: "note=original\nnotebook=second\n|<>", stderr: "" });
  });
