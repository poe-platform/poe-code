import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick GIFs: red at 16cs, blue at 36cs.
const first = Buffer.from("R0lGODlhBAACAPAAAP8AAAAAACH5BAgQAAAAIf4FRmlyc3QALAAAAAAEAAIAAAIDhG8FADs=", "base64");
const second = Buffer.from("R0lGODlhBAACAPAAAAAA/wAAACH5BAwkAAAAIf4GU2Vjb25kACwAAAAABAACAAACA4RvBQA7", "base64");
const inputs = ["/first.gif", "/second.gif"];

  it.each([
    { args: [...inputs, "-set", "delay", "bad", "-format", "%T|", "info:"], stdout: "0|0|" },
    { args: [...inputs, "-set", "delay", "bad", "/out.gif"], delays: [0, 0] },
    { args: ["-delay", "bad", ...inputs, "/out.gif"], error: true },
    { args: [...inputs, "-set", "delay", "16", "-format", "%T|", "info:"], stdout: "16|16|" },
    { args: [...inputs, "-set", "delay", "16", "/out.gif"], delays: [160, 160] },
    { args: [...inputs, "-format", "%T|", "info:"], stdout: "16|36|" },
  ])(`sync handles delay properties independently of options: $args`, async ({ args, stdout, delays, error }) => {
    const sentinel = new TextEncoder().encode("KEEP");
    const files = new Map<string, Uint8Array>([[inputs[0]!, first], [inputs[1]!, second], ["/out.gif", sentinel]]);

    const result = runConvertCliSync(args, files);
    expect(result).toMatchObject({ exitCode: error ? 1 : 0 });
    expect(result.stdout).toBe(stdout ?? "");
    expect(result.stderr).toBe(error ? "magick: invalid argument for option '-delay' 'bad'\n" : "");
    const output = files.get("/out.gif")!;
    if (!delays) {
      expect(output).toEqual(sentinel);
      return;
    }
    expect(decodeImage(output, { animated: true }).delay).toEqual(delays);
    for (const [page, input] of [first, second].entries()) {
      const original = decodeImage(input, { coalesce: false });
      expect(decodeImage(output, { page, coalesce: false })).toMatchObject({
        width: original.width, height: original.height, disposal: original.disposal,
        properties: original.properties, data: original.data,
      });
    }
  });
