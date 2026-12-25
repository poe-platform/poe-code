import type { OutputEncodeOptions, RgbaImage } from "../ast.js";
import { buildExifApp1Segment } from "./exif.js";

// TIFF/EXIF field names and storage types accepted by Sharp's string map.
const tags: Readonly<Record<string, readonly [number, number]>> = {
  ImageDescription: [0x010e, 2], Make: [0x010f, 2], Model: [0x0110, 2],
  Orientation: [0x0112, 3], XResolution: [0x011a, 5], YResolution: [0x011b, 5],
  ResolutionUnit: [0x0128, 3], Software: [0x0131, 2], DateTime: [0x0132, 2],
  Artist: [0x013b, 2], Copyright: [0x8298, 2],
  ExposureTime: [0x829a, 5], FNumber: [0x829d, 5], ExposureProgram: [0x8822, 3],
  ISOSpeedRatings: [0x8827, 3], DateTimeOriginal: [0x9003, 2], DateTimeDigitized: [0x9004, 2],
  OffsetTime: [0x9010, 2], OffsetTimeOriginal: [0x9011, 2], OffsetTimeDigitized: [0x9012, 2],
  ShutterSpeedValue: [0x9201, 10], ApertureValue: [0x9202, 5], BrightnessValue: [0x9203, 10],
  ExposureBiasValue: [0x9204, 10], MaxApertureValue: [0x9205, 5], SubjectDistance: [0x9206, 5],
  MeteringMode: [0x9207, 3], LightSource: [0x9208, 3], Flash: [0x9209, 3], FocalLength: [0x920a, 5],
  SubSecTime: [0x9290, 2], SubSecTimeOriginal: [0x9291, 2], SubSecTimeDigitized: [0x9292, 2],
  ColorSpace: [0xa001, 3], PixelXDimension: [0xa002, 4], PixelYDimension: [0xa003, 4],
  RelatedSoundFile: [0xa004, 2], FocalPlaneXResolution: [0xa20e, 5], FocalPlaneYResolution: [0xa20f, 5],
  FocalPlaneResolutionUnit: [0xa210, 3], SensingMethod: [0xa217, 3],
  CustomRendered: [0xa401, 3], ExposureMode: [0xa402, 3], WhiteBalance: [0xa403, 3],
  DigitalZoomRatio: [0xa404, 5], FocalLengthIn35mmFilm: [0xa405, 3], SceneCaptureType: [0xa406, 3],
  GainControl: [0xa407, 3], Contrast: [0xa408, 3], Saturation: [0xa409, 3], Sharpness: [0xa40a, 3],
  SubjectDistanceRange: [0xa40c, 3], ImageUniqueID: [0xa420, 2], CameraOwnerName: [0xa430, 2],
  BodySerialNumber: [0xa431, 2], LensSpecification: [0xa432, 5], LensMake: [0xa433, 2],
  LensModel: [0xa434, 2], LensSerialNumber: [0xa435, 2],
  GPSVersionID: [0x0000, 1], GPSLatitudeRef: [0x0001, 2], GPSLatitude: [0x0002, 5],
  GPSLongitudeRef: [0x0003, 2], GPSLongitude: [0x0004, 5], GPSAltitudeRef: [0x0005, 1],
  GPSAltitude: [0x0006, 5], GPSTimeStamp: [0x0007, 5], GPSSatellites: [0x0008, 2],
  GPSStatus: [0x0009, 2], GPSMeasureMode: [0x000a, 2], GPSDOP: [0x000b, 5],
  GPSSpeedRef: [0x000c, 2], GPSSpeed: [0x000d, 5], GPSTrackRef: [0x000e, 2], GPSTrack: [0x000f, 5],
  GPSImgDirectionRef: [0x0010, 2], GPSImgDirection: [0x0011, 5], GPSMapDatum: [0x0012, 2],
  GPSDestLatitudeRef: [0x0013, 2], GPSDestLatitude: [0x0014, 5], GPSDestLongitudeRef: [0x0015, 2],
  GPSDestLongitude: [0x0016, 5], GPSDestBearingRef: [0x0017, 2], GPSDestBearing: [0x0018, 5],
  GPSDestDistanceRef: [0x0019, 2], GPSDestDistance: [0x001a, 5], GPSDateStamp: [0x001d, 2],
  GPSDifferential: [0x001e, 3], GPSHPositioningError: [0x001f, 5],
  InteroperabilityIndex: [0x0001, 2]
};

/** Relocate edited directories, keeping opaque input values and their offsets in merge mode. */
export function writeExif(image: Pick<RgbaImage, "exif" | "orientation" | "density" | "resolution" | "width" | "height">, options: OutputEncodeOptions): Uint8Array {
  if (options.exifMerge && image.exif && image.exif.length > 16 * 1024 * 1024) throw new Error("EXIF profile exceeds 16 MiB");
  const raw = buildExifApp1Segment({
    ...(options.exifMerge && image.exif ? { exif: image.exif } : {}),
    orientation: options.orientation ?? image.orientation,
    density: options.density ?? image.density,
    ...(image.resolution ? { resolution: image.resolution } : {}),
    width: image.width, height: image.height
  }).subarray(6);
  const little = raw[0] === 73;
  const source = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  if (raw.length < 8 || source.getUint16(2, little) !== 42) throw new Error("Invalid EXIF header");
  const directories = Array.from({ length: 5 }, () => new Map<number, { entry: Uint8Array; data?: Uint8Array }>());
  const edited = directories.map((_, index) => Object.keys(options.exif?.[`ifd${index}`] ?? {}).some(name => Object.hasOwn(tags, name)));
  const links = [[0, 2, 0x8769], [0, 3, 0x8825], [2, 4, 0xa005]] as const;
  for (const [parent, child] of [...links].reverse()) if (edited[child]) edited[parent] = true;
  edited[0] = true;
  const nextDirectories = [0, 0, 0, 0, 0];
  const readDirectory = (offset: number, index: number): number => {
    if (!offset) return 0;
    if (offset < 8 || offset + 2 > raw.length) throw new Error("Invalid EXIF directory");
    const count = source.getUint16(offset, little), end = offset + 2 + count * 12;
    if (end + 4 > raw.length) throw new Error("Truncated EXIF directory");
    for (let at = offset + 2; at < end; at += 12) {
      directories[index]!.set(source.getUint16(at, little), { entry: raw.subarray(at, at + 12) });
    }
    return nextDirectories[index] = source.getUint32(end, little);
  };
  readDirectory(source.getUint32(4, little), 0);
  if (edited[1]) readDirectory(nextDirectories[0]!, 1);
  for (const [parent, child, tag] of links) {
    if (!edited[child]) continue;
    const entry = directories[parent]!.get(tag)?.entry;
    if (entry) {
      const view = new DataView(entry.buffer, entry.byteOffset, 12);
      if (view.getUint16(2, little) !== 4 || view.getUint32(4, little) !== 1) throw new Error("Invalid EXIF directory pointer");
      readDirectory(view.getUint32(8, little), child);
    }
  }
  let size = raw.length + (raw.length & 1);
  for (const [ifd, fields] of Object.entries(options.exif!)) {
    const index = ["ifd0", "ifd1", "ifd2", "ifd3", "ifd4"].indexOf(ifd);
    if (index < 0) continue;
    for (const [name, value] of Object.entries(fields)) {
      const spec = Object.hasOwn(tags, name) ? tags[name] : undefined;
      if (!spec) continue; // libvips ignores unknown EXIF field names.
      const [tag, type] = spec;
      let data: Uint8Array, count: number;
      if (type === 2) {
        if (size + value.length * 3 + 1 > 16 * 1024 * 1024) throw new Error("EXIF profile exceeds 16 MiB");
        data = new TextEncoder().encode(value + "\0"); count = data.length;
      } else {
        const values = value.trim().split(" ").filter(Boolean);
        count = values.length;
        const length = count * (type === 5 || type === 10 ? 8 : type === 4 ? 4 : type === 3 ? 2 : 1);
        if (size + length + 12 > 16 * 1024 * 1024) throw new Error("EXIF profile exceeds 16 MiB");
        data = new Uint8Array(length);
        const view = new DataView(data.buffer);
        for (let i = 0; i < count; i++) {
          const parts = values[i]!.split("/"), number = Number(parts[0]);
          if (!Number.isFinite(number)) throw new Error(`Invalid EXIF value for ${name}`);
          if (type === 5 || type === 10) {
            const denominator = parts.length > 1 ? Number(parts[1]) : 1;
            if (!Number.isFinite(denominator) || denominator === 0) throw new Error(`Invalid EXIF value for ${name}`);
            if (type === 10) { view.setInt32(i * 8, number, little); view.setInt32(i * 8 + 4, denominator, little); }
            else { view.setUint32(i * 8, number, little); view.setUint32(i * 8 + 4, denominator, little); }
          } else if (type === 4) view.setUint32(i * 4, number, little);
          else if (type === 3) view.setUint16(i * 2, number, little);
          else data[i] = number;
        }
      }
      const entry = new Uint8Array(12), view = new DataView(entry.buffer);
      view.setUint16(0, tag, little); view.setUint16(2, type, little); view.setUint32(4, count, little);
      if (data.length <= 4) entry.set(data, 8);
      directories[index]!.set(tag, { entry, ...(data.length > 4 ? { data } : {}) });
      size += 12 + data.length + (data.length & 1);
      if (size > 16 * 1024 * 1024) throw new Error("EXIF profile exceeds 16 MiB");
    }
  }
  for (const [parent, child, tag] of [...links].reverse()) if (directories[child]!.size) {
    const entry = new Uint8Array(12), view = new DataView(entry.buffer);
    view.setUint16(0, tag, little); view.setUint16(2, 4, little); view.setUint32(4, 1, little);
    directories[parent]!.set(tag, { entry });
  }
  let length = raw.length + (raw.length & 1);
  const offsets = directories.map((directory, index) => {
    if (!edited[index] || (index && !directory.size)) return 0;
    if (directory.size > 65535) throw new Error("Too many EXIF fields");
    const offset = length; length += 6 + directory.size * 12; return offset;
  });
  const dataOffset = length;
  for (const directory of directories) for (const { data } of directory.values()) if (data) length += data.length + (data.length & 1);
  if (length > 16 * 1024 * 1024) throw new Error("EXIF profile exceeds 16 MiB");
  const result = new Uint8Array(length), view = new DataView(result.buffer);
  result.set(raw); view.setUint32(4, offsets[0]!, little);
  let position = dataOffset;
  for (let index = 0; index < directories.length; index++) {
    const offset = offsets[index]!;
    if (!offset) continue;
    const directory = directories[index]!;
    view.setUint16(offset, directory.size, little);
    let at = offset + 2;
    for (const [tag, { entry, data }] of [...directory].sort(([a], [b]) => a - b)) {
      result.set(entry, at);
      const link = links.find(([parent, , pointer]) => parent === index && pointer === tag);
      if (link && offsets[link[1]]) view.setUint32(at + 8, offsets[link[1]]!, little);
      if (data) {
        view.setUint32(at + 8, position, little); result.set(data, position);
        position += data.length + (data.length & 1);
      }
      at += 12;
    }
    view.setUint32(at, index === 0 && offsets[1] ? offsets[1] : nextDirectories[index]!, little);
  }
  return result;
}
