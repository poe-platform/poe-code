import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "@poe-code/image-ast";

import { createCommandArguments } from "safe-bash-contracts/command";
import { runMagickCliSync } from "./index.js";

// Native ImageMagick keeps only the first input's comment and label in either direction.
const properties = [
  { comment: "FirstNote", label: "FirstLabel", asset: "FirstAsset" },
  { comment: "SecondNote", label: "SecondLabel" },
  undefined,
];
const inputs = properties.map((properties, index) => encodeImage({
  width: 1, height: 1, data: Uint8Array.of(index === 0 ? 255 : 0, 0, index === 1 ? 255 : 0, 255),
  format: "png", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false, ...(properties ? { properties } : {}),
}, { format: "png" }).data);

  for (const direction of ["+append", "-append"]) {
    it.each([[0, 1], [1, 0], [2, 0], [0]])(
      `sync ${direction} preserves the first properties for inputs %j`, async (...order) => {
        const files = new Map(inputs.map((input, index) => [`/${index}.png`, input]));

        const argumentValues = createCommandArguments([...order.map(index => `/${index}.png`), direction, "/out.png"]);

        const result = runMagickCliSync(argumentValues.args, files);
        expect(result.stderr).toBe("");
        expect(result.exitCode).toBe(0);
        const output = decodeImage(files.get("/out.png")!);
        expect(output.properties?.comment).toBe(properties[order[0]!]?.comment);
        expect(output.properties?.label).toBe(properties[order[0]!]?.label);
        expect(output.properties?.asset).toBe(properties[order[0]!]?.asset);
        expect([output.width, output.height]).toEqual(direction === "+append" ? [order.length, 1] : [1, order.length]);
        expect([...output.data]).toEqual(order.flatMap(index => [...decodeImage(inputs[index]!).data]));
      },
    );
  }
