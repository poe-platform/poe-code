import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runMagickCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI GIFs, retained byte-for-byte.
const first = Buffer.from("R0lGODlhBAACAPAAAP8AAAAAACH5BAgQAAAAIf4FRmlyc3QALAAAAAAEAAIAAAIDhG8FADs=", "base64");
const second = Buffer.from("R0lGODlhBAACAPAAAAAA/wAAACH5BAwkAAAAIf4GU2Vjb25kACwAAAAABAACAAACA4RvBQA7", "base64");

  it.each([
    { args: ["-delay", "10", "/first.gif", "+delay", "/second.gif"], delays: [100, 0] },
    { args: ["-delay", "10", "/first.gif", "-delay", "0", "/second.gif"], delays: [100, 0] },
    { args: ["+delay", "/first.gif", "/second.gif"], delays: [0, 0] },
    { args: ["/first.gif", "/second.gif", "+delay"], delays: [160, 360] },
    { args: ["+delay", "/first.gif", "-delay", "25", "/second.gif"], delays: [0, 250] },
  ])(`resets delay only for subsequent inputs (sync): $args`, async ({ args, delays }) => {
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
