import { expect, it } from "vitest";
import sharp, { decodeImage } from "@poe-code/image-ast";

import { runIdentifyCliSync, runMagickCliSync } from "./index.js";

const tile = Buffer.from("P3\n3 2\n255\n255 0 0  0 255 0  0 0 255\n0 0 0  255 255 255  128 64 32\n");
// ImageMagick 7.1.2-35: magick tile.ppm -quality 83 photo.jpg
const photo = Buffer.from("/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAUEBAUEAwUFBAUGBgUGCA4JCAcHCBEMDQoOFBEVFBMRExMWGB8bFhceFxMTGyUcHiAhIyMjFRomKSYiKR8iIyL/2wBDAQYGBggHCBAJCRAiFhMWIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiIiL/wAARCAACAAMDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAbEAADAAMBAQAAAAAAAAAAAAABAgMABAVBUf/EABUBAQEAAAAAAAAAAAAAAAAAAAQG/8QAGxEAAgEFAAAAAAAAAAAAAAAAAAECAwU0crH/2gAMAwEAAhEDEQA/AJ53NHUq/HrXVg9K8Llu7tMEszaECzE+kkkk/TjGMtbZhUdY8QlH/9k=", "base64");

  it.each([
    { path: "/tile.ppm", bytes: tile, stdout: "0|92" },
    { path: "/photo.jpg", bytes: photo, stdout: "83|83" },
    { path: "/progressive.jpg", bytes: sharp(tile).jpeg({ quality: 83, progressive: true }).toBufferSync(), stdout: "83|83" }
  ])(`reports stored FX quality independently of the %Q fallback (sync): $path`, async ({ path, bytes, stdout }) => {
    const files = new Map([[path, bytes]]);

    const args = ["-format", "%[fx:quality]|%Q", path];

    const result = runIdentifyCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout, stderr: "" });
  });

  it("uses stored quality in pixel FX arithmetic (" + "sync" + ")", async () => {
    const files = new Map([["/photo.jpg", photo]]);

    const args = ["/photo.jpg", "-fx", "quality/100", "/out.png"];
    const result = runMagickCliSync(args, files);
    expect(result).toEqual({ exitCode: 0, stdout: "", stderr: "" });
    const output = files.get("/out.png")!;
    expect(Array.from(decodeImage(output).data)).toEqual(Array.from({ length: 6 }, () => [212, 212, 212, 255]).flat());
  });
