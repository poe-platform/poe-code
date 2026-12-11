import sharp from "sharp";
import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI GIFs, retained byte-for-byte.
const first = Buffer.from("R0lGODlhBAACAPAAAP8AAAAAACH5BAgQAAAAIf4FRmlyc3QALAAAAAAEAAIAAAIDhG8FADs=", "base64");
const second = Buffer.from("R0lGODlhBAACAPAAAAAA/wAAACH5BAwkAAAAIf4GU2Vjb25kACwAAAAABAACAAACA4RvBQA7", "base64");

  it.each([
    { args: ["-delay", "50", "/first.gif", "/second.gif"], delays: [500, 500] },
    { args: ["-delay", "50%", "/first.gif", "/second.gif"], delays: [500, 500] },
    { args: ["/first.gif", "-delay", "50%", "/second.gif"], delays: [160, 500] },
    { args: ["/first.gif", "/second.gif", "-delay", "50%"], delays: [160, 360] },
    { args: ["/first.gif", "/second.gif", "-set", "delay", "50"], delays: [500, 500] },
    { args: ["/first.gif", "/second.gif", "-set", "delay", "50%"], delays: [500, 500] },
  ])(`keeps the numeric value of percent-suffixed GIF delays (sync): $args`, async ({ args, delays }) => {
    const files = new Map<string, Uint8Array>([["/first.gif", first], ["/second.gif", second]]);

    const argv = [...args, "/out.gif"];
    const result = runConvertCliSync(argv, files);
    expect(result).toMatchObject({ exitCode: 0 });
    const output = files.get("/out.gif")!;
    expect((await sharp(output, { animated: true }).metadata()).delay).toEqual(delays);
    for (const [page, input] of [first, second].entries()) {
      const original = decodeImage(input, { coalesce: false });
      const frame = decodeImage(output, { page, coalesce: false });
      expect(frame).toMatchObject({
        width: original.width, height: original.height, disposal: original.disposal,
        properties: original.properties, data: original.data,
      });
    }
  });
