import { expect, it } from "vitest";
import sharp from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Original GIFs from the malformed-delay reproduction.
const first = Buffer.from("R0lGODlhBAACAPAAAP8AAAAAACH5BAgQAAAAIf4FRmlyc3QALAAAAAAEAAIAAAIDhG8FADs=", "base64");
const second = Buffer.from("R0lGODlhBAACAPAAAAAA/wAAACH5BAwkAAAAIf4GU2Vjb25kACwAAAAABAACAAACA4RvBQA7", "base64");

  it.each(["bogus", "20ms", "12xbogus"])(`rejects -delay %s without overwriting a GIF (sync)`, async value => {
    const keep = new TextEncoder().encode("KEEP");
    const files = new Map<string, Uint8Array>([["first.gif", first], ["second.gif", second], ["out.gif", keep]]);

    const args = ["-delay", value, "first.gif", "second.gif", "out.gif"];

    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("invalid argument for option '-delay'");
    expect(files.get("out.gif")).toEqual(keep);
  });

  it(`keeps -set delay bogus permissive (sync)`, async () => {
    const files = new Map<string, Uint8Array>([["first.gif", first], ["second.gif", second]]);

    const args = ["first.gif", "second.gif", "-set", "delay", "bogus", "out.gif"];
    const result = runConvertCliSync(args, files);
    expect(result.exitCode).toBe(0);
    const output = files.get("out.gif")!;
    expect((await sharp(output, { animated: true }).metadata()).delay).toEqual([0, 0]);
  });
