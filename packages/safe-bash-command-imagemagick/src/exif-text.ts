const tags: Readonly<Record<number, string>> = {
  258: "BitsPerSample", 259: "Compression",
  270: "ImageDescription", 271: "Make", 272: "Model", 274: "Orientation",
  282: "XResolution", 283: "YResolution", 296: "ResolutionUnit", 305: "Software",
  306: "DateTime", 315: "Artist", 513: "JPEGInterchangeFormat", 514: "JPEGInterchangeFormatLength", 531: "YCbCrPositioning", 33432: "Copyright",
  33434: "ExposureTime", 33437: "FNumber", 34665: "ExifOffset",
  34850: "ExposureProgram", 34855: "PhotographicSensitivity", 34853: "GPSInfo",
  34856: "OECF", 34867: "ISOSpeed",
  36864: "ExifVersion", 36867: "DateTimeOriginal", 36868: "DateTimeDigitized",
  36880: "OffsetTime", 36881: "OffsetTimeOriginal", 36882: "OffsetTimeDigitized",
  37121: "ComponentsConfiguration", 37122: "CompressedBitsPerPixel",
  37377: "ShutterSpeedValue", 37378: "ApertureValue", 37379: "BrightnessValue",
  37380: "ExposureBiasValue", 37381: "MaxApertureValue", 37382: "SubjectDistance",
  37383: "MeteringMode", 37384: "LightSource", 37385: "Flash", 37386: "FocalLength",
  37396: "SubjectArea", 37500: "MakerNote",
  37510: "UserComment", 37520: "SubSecTime", 37521: "SubSecTimeOriginal", 37522: "SubSecTimeDigitized",
  40960: "FlashPixVersion", 40961: "ColorSpace", 40962: "PixelXDimension", 40963: "PixelYDimension",
  40965: "InteroperabilityOffset", 41486: "FocalPlaneXResolution", 41487: "FocalPlaneYResolution",
  41488: "FocalPlaneResolutionUnit", 41495: "SensingMethod", 41728: "FileSource", 41729: "SceneType",
  41985: "CustomRendered", 41986: "ExposureMode", 41987: "WhiteBalance", 41988: "DigitalZoomRatio",
  41989: "FocalLengthIn35mmFilm", 41990: "SceneCaptureType", 41991: "GainControl",
  41992: "Contrast", 41993: "Saturation", 41994: "Sharpness", 41996: "SubjectDistanceRange", 42016: "ImageUniqueID",
  42032: "CameraOwnerName", 42033: "BodySerialNumber", 42034: "LensSpecification",
  42035: "LensMake", 42036: "LensModel", 42037: "LensSerialNumber",
  50341: "PrintImageMatching"
};
const gpsTags = ["GPSVersionID", "GPSLatitudeRef", "GPSLatitude", "GPSLongitudeRef", "GPSLongitude", "GPSAltitudeRef", "GPSAltitude", "GPSTimeStamp", "GPSSatellites", "GPSStatus", "GPSMeasureMode", "GPSDOP", "GPSSpeedRef", "GPSSpeed", "GPSTrackRef", "GPSTrack", "GPSImgDirectionRef", "GPSImgDirection", "GPSMapDatum", "GPSDestLatitudeRef", "GPSDestLatitude", "GPSDestLongitudeRef", "GPSDestLongitude", "GPSDestBearingRef", "GPSDestBearing", "GPSDestDistanceRef", "GPSDestDistance", "GPSProcessingMethod", "GPSAreaInformation", "GPSDateStamp", "GPSDifferential", "GPSHPositioningError"];
const interoperabilityTags: Readonly<Record<number, string>> = { 1: "InteroperabilityIndex", 2: "InteroperabilityVersion" };
const typeSizes = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8];

/** Read bounded TIFF directories, preserving EXIF rational values and tag names. */
export function readExifTextProperties(profile: Uint8Array): Record<string, string> {
  const properties: Record<string, string> = {};
  if (profile.length < 8) return properties;
  const little = profile[0] === 73 && profile[1] === 73;
  if (!little && !(profile[0] === 77 && profile[1] === 77)) return properties;
  const view = new DataView(profile.buffer, profile.byteOffset, profile.byteLength);
  if (view.getUint16(2, little) !== 42) return properties;
  const directories = [{ offset: view.getUint32(4, little), gps: false, interoperability: false, thumbnail: false }];
  const visited = new Set<number>();
  for (let directory = 0; directory < directories.length; directory++) {
    const { offset: ifd, gps, interoperability, thumbnail } = directories[directory]!;
    if (visited.has(ifd) || ifd < 8 || ifd + 2 > profile.length) continue;
    visited.add(ifd);
    const count = view.getUint16(ifd, little);
    for (let index = 0; index < count; index++) {
      const entry = ifd + 2 + index * 12;
      if (entry + 12 > profile.length) break;
      const tag = view.getUint16(entry, little), type = view.getUint16(entry + 2, little);
      const name = gps ? gpsTags[tag] : interoperability ? interoperabilityTags[tag] : tags[tag];
      const size = typeSizes[type], count = view.getUint32(entry + 4, little);
      if (!name || !size || !count) continue;
      // These tags are ASCII by definition; do not reinterpret malformed text.
      if ([270, 271, 272, 315].includes(tag) && type !== 2) continue;
      const length = count * size;
      const offset = length <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
      if (offset + length > profile.length) continue;
      if (!gps && !interoperability && (tag === 34665 || tag === 34853 || tag === 40965) && type === 4 && count === 1) {
        // ImageMagick names the nested interoperability IFD with the Thumbnail prefix.
        directories.push({ offset: view.getUint32(offset, little), gps: tag === 34853, interoperability: tag === 40965, thumbnail: thumbnail || tag === 40965 });
      }
      let value: string;
      if (type === 2 || type === 7 || tag === 0 && gps) {
        const bytes = profile.subarray(offset, offset + length);
        const end = type === 2 || type === 7 ? bytes.indexOf(0) : -1;
        const text = end < 0 ? bytes : bytes.subarray(0, end);
        // Common writers store UTF-8 in ASCII fields; retain control-byte sanitization.
        value = type === 2 ? new TextDecoder().decode(text.map(byte => byte < 32 || byte === 127 ? 46 : byte))
          : !gps && tag === 34856 ? new TextDecoder().decode(text)
          : Array.from(text, byte => byte >= 32 && byte < 127 ? String.fromCharCode(byte) : ".").join("");
      } else {
        const values: string[] = [];
        for (let item = 0; item < count; item++) {
          const at = offset + item * size;
          switch (type) {
            case 1: values.push(String(view.getUint8(at))); break;
            case 3: values.push(String(view.getUint16(at, little))); break;
            case 4: values.push(String(view.getUint32(at, little))); break;
            case 5: values.push(`${view.getUint32(at, little)}/${view.getUint32(at + 4, little)}`); break;
            case 6: values.push(String(view.getInt8(at))); break;
            case 8: values.push(String(view.getInt16(at, little))); break;
            case 9: values.push(String(view.getInt32(at, little))); break;
            case 10: values.push(`${view.getInt32(at, little)}/${view.getInt32(at + 4, little)}`); break;
            case 11: values.push(String(view.getFloat32(at, little))); break;
            case 12: values.push(String(view.getFloat64(at, little))); break;
          }
        }
        value = values.join(!gps && tag === 258 ? ", " : ",");
      }
      properties[`exif:${thumbnail ? "Thumbnail." : ""}${name}`] = value;
    }
    // Only IFD0's next directory is the standard EXIF thumbnail (IFD1).
    const next = ifd + 2 + count * 12;
    if (directory === 0 && next + 4 <= profile.length) {
      directories.push({ offset: view.getUint32(next, little), gps: false, interoperability: false, thumbnail: true });
    }
  }
  return properties;
}
