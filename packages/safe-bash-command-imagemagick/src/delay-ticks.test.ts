import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI GIFs, retained byte-for-byte.
const first = Buffer.from("R0lGODlhBAACAPAAAP8AAAAAACH5BAgQAAAAIf4FRmlyc3QALAAAAAAEAAIAAAIDhG8FADs=", "base64");
const second = Buffer.from("R0lGODlhBAACAPAAAAAA/wAAACH5BAwkAAAAIf4GU2Vjb25kACwAAAAABAACAAACA4RvBQA7", "base64");

  it.each([
    { args: ["-delay", "17x", "/first.gif", "/second.gif"], delays: [170, 170] },
    { args: ["/first.gif", "/second.gif", "-set", "delay", "17x"], delays: [170, 170] },
    { args: ["-delay", "17x0", "/first.gif", "/second.gif"], delays: [17000, 17000] },
    { args: ["/first.gif", "/second.gif", "-set", "delay", "17x0"], delays: [17000, 17000] },
    { args: ["-delay", "17", "/first.gif", "/second.gif"], delays: [170, 170] },
    { args: ["/first.gif", "/second.gif", "-set", "delay", "17"], delays: [170, 170] },
  ])(`distinguishes omitted and zero tick rates (sync): $args`, async ({ args, delays }) => {
    const files = new Map<string, Uint8Array>([
      ["/first.gif", first], ["/second.gif", second], ["/out.gif", new TextEncoder().encode("KEEP")],
    ]);

    const argv = [...args, "/out.gif"];
    const result = runMagickCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = files.get("/out.gif")!;
    expect(decodeImage(output, { animated: true }).delay).toEqual(delays);
    for (const [page, input] of [first, second].entries()) {
      const original = decodeImage(input, { coalesce: false });
      const frame = decodeImage(output, { page, coalesce: false });
      expect(frame).toMatchObject({
        width: original.width, height: original.height, disposal: original.disposal,
        properties: original.properties, data: original.data,
      });
    }
  });
