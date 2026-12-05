import { sha256 } from "safe-bash-checksum-engine/sha256";
import type { RgbaImage } from "../ast.js";

/** Metadata participates so stripping a profile cannot restore it via passthrough. */
export function jpegSourceHash(image: Pick<RgbaImage, "app1" | "photoshop" | "icc" | "iptc" | "exif" | "xmp" | "properties">) {
  const profiles = [image.app1, image.photoshop, image.icc, image.iptc, image.exif, image.xmp];
  const hash = sha256.create();
  try {
    hash.update(new TextEncoder().encode(JSON.stringify([image.properties ?? {}, profiles.map(bytes => bytes?.length ?? 0)])));
    for (const profile of profiles) if (profile) hash.update(profile);
    return hash;
  } catch (error) { hash.destroy(); throw error; }
}
