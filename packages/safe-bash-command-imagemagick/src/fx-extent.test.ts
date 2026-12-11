import { expect, it } from "vitest";
import { decodeImage } from "@poe-code/image-ast";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const tile = Buffer.from("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
// ImageMagick 7.1.2-35 Q16-HDRI: magick tile.ppm -quality 83 photo.jpg.
const photo = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUEBAUEAwUFBAUGBgUGCA4JCAcHCBEMDQoOFBEVFBMRExMWGB8bFhceFxMTGyUcHiAhIyMjFRomKSYiKR8iIyL/2wBDAQYGBggHCBAJCRAiFhMWIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAbEAADAAMBAQAAAAAAAAAAAAABAgMABAVBUf/EABUBAQEAAAAAAAAAAAAAAAAAAAQG/8QAGxEAAgEFAAAAAAAAAAAAAAAAAAECAwU0crH/2gAMAwEAAhEDEQA/AJ53NHUq/HrXVg9K8Llu7tMEszaECzE+kkkk/TjGMtbZhUdY8QlH/9k=", "base64");
const format = "%[fx:extent]|%b|%[fx:extent/2]";

  it.each([
    { path: "/tile.ppm", bytes: tile },
    { path: "/photo.jpg", bytes: photo }
  ])(`reports encoded input bytes through FX extent (sync): $path`, async ({ path, bytes }) => {
    const files = new Map([[path, bytes]]);

    const args = ["-format", format, path];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: `${bytes.length}|${bytes.length}B|${bytes.length / 2}`, stderr: "" });
  });

  it(`keeps input extent after resizing and reports zero for generated images (sync)`, async () => {
    const files = new Map([["/tile.ppm", tile]]);

    const args = ["/tile.ppm", "-resize", "1x1!", "xc:red", "-format", "%[fx:extent]|%b;\n", "info:"];
    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "67|67B;\n0|0B;\n", stderr: "" });
  });

  it(`selects each input's encoded extent in pixel FX arithmetic (sync)`, async () => {
    const files = new Map([["/tile.ppm", tile], ["/photo.jpg", photo]]);

    const args = ["/tile.ppm", "/photo.jpg", "-fx", `u[0].extent+v.extent==${tile.length + photo.length}?0.5:0`, "/out.png"];
    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("/out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual(Array.from({ length: 6 }, () => [128, 128, 128, 255]).flat());
  });
