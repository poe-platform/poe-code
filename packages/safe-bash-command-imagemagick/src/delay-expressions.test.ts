import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runConvertCliSync } from "./index.js";

// Native ImageMagick 7.1.2-35 Q16-HDRI GIFs, retained byte-for-byte.
const first = Buffer.from("R0lGODlhBAACAPAAAP8AAAAAACH5BAgQAAAAIf4FRmlyc3QALAAAAAAEAAIAAAIDhG8FADs=", "base64");
const second = Buffer.from("R0lGODlhBAACAPAAAAAA/wAAACH5BAwkAAAAIf4GU2Vjb25kACwAAAAABAACAAACA4RvBQA7", "base64");

  for (const inputs of [["/first.gif", "/second.gif"], ["/pair.gif"]]) {
    it.each([
      { args: [...inputs, "-set", "delay", "%[fx:t+10]"], delays: [100, 110] },
      { args: [...inputs, "-set", "delay", "%T"], delays: [160, 360] },
      { args: ["-delay", "%[fx:t+10]", ...inputs], delays: [100, 100] },
      { args: ["-delay", "20", ...inputs], delays: [200, 200] },
      { args: [...inputs, "-set", "delay", "20"], delays: [200, 200] },
    ])(`expands native GIF delay expressions (sync, ${inputs.join(" ")}): $args`, async ({ args, delays }) => {
      const files = new Map<string, Uint8Array>([["/first.gif", first], ["/second.gif", second]]);

      expect(runConvertCliSync(["/first.gif", "/second.gif", "/pair.gif"], files).exitCode).toBe(0);

      const argv = [...args, "/out.gif"];
      const result = runConvertCliSync(argv, files);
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
  }
