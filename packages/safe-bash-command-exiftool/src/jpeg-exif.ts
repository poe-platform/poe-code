import type { MetadataTag } from "./png.js";
import type { Resources } from "./resources.js";
import { canonSettingsTags, canonTags, exifTags, fujiTags, gpsTags, interopTags, nikonTags, stimTags } from "./jpeg-tags.js";

export type AddJpegTag = (name: string, value: string, group: string, offset: number,
  details?: Partial<Pick<MetadataTag, "id" | "raw" | "binary" | "printValue" | "listValues">>) => void;

export function printExposureTime(seconds: number): string {
  if (seconds > 0 && seconds < 0.25001) return "1/" + Math.round(1 / seconds);
  const value = seconds.toFixed(1);
  return value.endsWith(".0") ? value.slice(0, -2) : value;
}

const widths: Readonly<Record<number, number>> = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 6: 1, 7: 1, 8: 2, 9: 4, 10: 8, 11: 4, 12: 8, 13: 4 };
export const exifPrintConversions: Readonly<Record<string, Readonly<Record<number, string>>>> = {
  ImageArrangement: ["Parallel View Alignment", "Cross View Alignment"],
  Flash: {
    0x00: "No Flash",
    0x01: "Fired",
    0x05: "Fired, Return not detected",
    0x07: "Fired, Return detected",
    0x08: "On, Did not fire",
    0x09: "On, Fired",
    0x0d: "On, Return not detected",
    0x0f: "On, Return detected",
    0x10: "Off, Did not fire",
    0x14: "Off, Did not fire, Return not detected",
    0x18: "Auto, Did not fire",
    0x19: "Auto, Fired",
    0x1d: "Auto, Fired, Return not detected",
    0x1f: "Auto, Fired, Return detected",
    0x20: "No flash function",
    0x30: "Off, No flash function",
    0x41: "Fired, Red-eye reduction",
    0x45: "Fired, Red-eye reduction, Return not detected",
    0x47: "Fired, Red-eye reduction, Return detected",
    0x49: "On, Red-eye reduction",
    0x4d: "On, Red-eye reduction, Return not detected",
    0x4f: "On, Red-eye reduction, Return detected",
    0x50: "Off, Red-eye reduction",
    0x58: "Auto, Did not fire, Red-eye reduction",
    0x59: "Auto, Fired, Red-eye reduction",
    0x5d: "Auto, Fired, Red-eye reduction, Return not detected",
    0x5f: "Auto, Fired, Red-eye reduction, Return detected",
  },

  SensitivityType: ["Unknown", "Standard Output Sensitivity", "Recommended Exposure Index", "ISO Speed",
    "Standard Output Sensitivity and Recommended Exposure Index", "Standard Output Sensitivity and ISO Speed",
    "Recommended Exposure Index and ISO Speed", "Standard Output Sensitivity, Recommended Exposure Index and ISO Speed"],
  ExposureProgram: ["Not Defined", "Manual", "Program AE", "Aperture-priority AE", "Shutter speed priority AE", "Creative (Slow speed)", "Action (High speed)", "Portrait", "Landscape", "Bulb"],
  ExposureMode: ["Auto", "Manual", "Auto bracket"], WhiteBalance: ["Auto", "Manual"],
  CustomRendered: ["Normal", "Custom"], SceneCaptureType: ["Standard", "Landscape", "Portrait", "Night"],
  Contrast: ["Normal", "Low", "High"], Saturation: ["Normal", "Low", "High"], Sharpness: ["Normal", "Soft", "Hard"],
  MeteringMode: { 0: "Unknown", 1: "Average", 2: "Center-weighted average", 3: "Spot", 4: "Multi-spot", 5: "Multi-segment", 6: "Partial", 255: "Other" },
  YCbCrPositioning: { 1: "Centered", 2: "Co-sited" },
  GPSAltitudeRef: ["Above Sea Level", "Below Sea Level"], GPSDifferential: ["No Correction", "Differential Corrected"],
};
const interopIndexes: Readonly<Record<string, string>> = {
  R98: "R98 - DCF basic file (sRGB)",
  R03: "R03 - DCF option file (Adobe RGB)",
  THM: "THM - DCF thumbnail file",
};
const decimal = (value: number): string => String(Number(value.toPrecision(15)));

export function inspectExif(bytes: Uint8Array, resources: Resources, add: AddJpegTag, absolute = 0, verbose?: (line: string) => void,
  layout?: (start: number, length: number, label: string, entry?: boolean) => void, unknown = false,
  table = { group: "IFD0", names: exifTags }): void {
  const header = (data: Uint8Array) => {
    if (data.length < 8) throw new Error("Truncated EXIF header");
    const little = data[0] === 73 && data[1] === 73;
    if (!little && !(data[0] === 77 && data[1] === 77)) throw new Error("Invalid EXIF byte order");
    const view = new DataView(data.buffer, data.byteOffset, data.length);
    if (view.getUint16(2, little) !== 42) throw new Error("Invalid EXIF header");
    return { data, view, little };
  };
  const root = header(bytes);
  layout?.(absolute, 8, "TIFF header");
  type Directory = typeof root & { offset: number; group: string; names: Readonly<Record<number, string>>; base: number; depth: number };
  const visited = new Set<string>();
  let make = "";
  function* readDirectory(directory: Directory): Generator<Directory> {
    const { data, view, little, offset, group, names, base } = directory;
    resources.admit("work", 64);
    const key = base + ":" + offset;
    if (visited.has(key)) throw new Error("Cyclic EXIF directory");
    visited.add(key);
    resources.admit("retained", 128);
    if (offset < 8 || offset > data.length - 2) throw new Error("Invalid EXIF directory");
    const count = view.getUint16(offset, little), end = offset + 2 + count * 12;
    // Some camera MakerNotes omit the next-directory pointer.
    if (end + (group === "Canon" || group === "Nikon" || group === "FujiFilm" ? 0 : 4) > data.length) throw new Error("Truncated EXIF directory");
    resources.admit("retained", directory.depth * 4 + 128);
    const indent = verbose ? "  " + "| ".repeat(directory.depth) : "";
    verbose?.(indent + "+ [" + group + " directory with " + count + " entries]\n");
    layout?.(base + offset, 2, group + " entries");
    let thumbnailOffset = 0, thumbnailLength = 0;
    const gps = new Map<number, { value: string; numbers: number[]; start: number }>();
    for (let index = 0; index < count; index++) {
      resources.admit("work", 64);
      const entry = offset + 2 + index * 12, id = view.getUint16(entry, little), type = view.getUint16(entry + 2, little);
      if (layout) resources.admit("retained", 512);
      const label = layout ? names[id] ?? ({ 0x8769: "ExifOffset", 0x8825: "GPSInfo", 0xa005: "InteropOffset", 0x014a: "SubIFD" } as Record<number, string>)[id] ?? "Tag 0x" + id.toString(16).padStart(4, "0") : "";
      layout?.(base + entry, 12, group + "-" + index.toString(16).padStart(2, "0") + " " + label, true);
      const count = view.getUint32(entry + 4, little), width = widths[type];
      if (!width) continue;
      const length = count * width, start = length <= 4 ? entry + 8 : view.getUint32(entry + 8, little);
      if (start > data.length || length > data.length - start) throw new Error("Truncated EXIF value");
      if (length > 4) layout?.(base + start, length, label + " value");
      resources.admit("work", length * 8);
      const raw = data.subarray(start, start + length);
      if (names === exifTags && [0x8769, 0x8825, 0xa005, 0x014a].includes(id) && (type === 4 || type === 13)) {
        for (let i = 0; i < count; i++) {
          const child = view.getUint32(start + i * 4, little);
          if (!child) continue;
          resources.admit("retained", 128);
          verbose?.(indent + "| " + index + ")  " + ({ 0x8769: "ExifOffset", 0x8825: "GPSInfo", 0xa005: "InteropOffset", 0x014a: "SubIFD" }[id]) + " (SubDirectory) -->\n");
          yield { ...directory, offset: child, depth: directory.depth + 1,
            group: id === 0x8825 ? "GPS" : id === 0xa005 ? "InteropIFD" : id === 0x014a ? "SubIFD" : "ExifIFD",
            names: id === 0x8825 ? gpsTags : id === 0xa005 ? interopTags : exifTags };
        }
        continue;
      }
      if (group === "Canon" && id === 1 && type === 3) {

        for (const [position, name] of Object.entries(canonSettingsTags)) {
          const index = Number(position);
          if (index >= count) continue;
          const value = view.getUint16(start + index * 2, little);
          const printValue = name === "MeteringMode" ? ["Default", "Spot", "Average", "Evaluative", "Partial", "Center-weighted average"][value]
            : name === "Quality" && value === 4 ? "RAW"
            : name === "SelfTimer" && value === 0 ? "Off" : undefined;
          add(name, String(value), group, base + start + index * 2, { id: index, ...(printValue === undefined ? {} : { printValue }) });
        }
        continue;
      }
      let name = names[id];
      if (!name) {
        if (!unknown || names !== exifTags || type !== 2) continue;
        resources.admit("work", 32);
        resources.admit("retained", 64);
        resources.admit("decoded", 22);
        name = "Exif_0x" + id.toString(16).padStart(4, "0");
      }
      resources.admit("retained", length * 32 + 128);
      resources.admit("decoded", length * 2);
      let value: string;
      const numbers: number[] = [];
      if (type === 2 || name.startsWith("XP") || ["ExifVersion", "FlashpixVersion", "InteropVersion", "MakerNoteVersion", "Version"].includes(name)) {
        value = new TextDecoder(name.startsWith("XP") ? "utf-16le" : "utf-8").decode(raw);
        if (name === "MakerNoteVersion" && raw.every(byte => byte <= 9)) value = [...raw].join("");
        const nul = value.indexOf("\0");
        if (name === "Copyright" && nul >= 0) {
          // Exif.pm RawConv joins the two notices and removes only space padding.
          let photographerEnd = nul;
          while (photographerEnd > 0 && value[photographerEnd - 1] === " ") photographerEnd--;
          const second = value.indexOf("\0", nul + 1);
          let editorEnd = second < 0 ? value.length : second;
          if (second >= 0) while (editorEnd > nul + 1 && value[editorEnd - 1] === " ") editorEnd--;
          const editor = value.slice(nul + 1, editorEnd);
          value = value.slice(0, photographerEnd) + "\n" + editor;
          if (value.endsWith("\n")) value = value.slice(0, -1);
        } else if (nul >= 0) value = value.slice(0, nul);
        // Exif.pm RawConv removes ASCII trailing whitespace for these tags only.
        if (["Make", "Model", "Artist", "Software"].includes(name)) {
          resources.admit("work", value.length);
          let end = value.length;
          while (end > 0) {
            const code = value.charCodeAt(end - 1);
            if (code !== 32 && (code < 9 || code > 13)) break;
            end--;
          }
          if (end < value.length) {
            resources.admit("retained", end * 2);
            value = value.slice(0, end);
          }
        }
      } else if (["UserComment", "GPSProcessingMethod", "GPSAreaInformation"].includes(name)) {
        if (raw.length < 8) throw new Error("Truncated EXIF encoded text");
        const encoding = new TextDecoder().decode(raw.subarray(0, 8));
        value = new TextDecoder(encoding === "UNICODE\0" ? (little ? "utf-16le" : "utf-16be") : encoding.startsWith("JIS") ? "shift_jis" : "utf-8").decode(raw.subarray(8));
        while (value.endsWith("\0")) value = value.slice(0, -1);
      } else if (name === "MakerNote" || (type === 7 && !["FileSource", "SceneType", "ComponentsConfiguration"].includes(name))) {
        add(name, `(Binary data ${length} bytes, use -b option to extract)`, group, base + start, { id, raw, binary: true });
        // PrintIM.pm validates the header and entry count before reading the version.
        // Some cameras store the count in the opposite order to the enclosing TIFF.
        if (name === "PrintIM" && length >= 16 && raw[0] === 80 && raw[1] === 114 && raw[2] === 105 && raw[3] === 110
          && raw[4] === 116 && raw[5] === 73 && raw[6] === 77
          && (16 + view.getUint16(start + 14, little) * 6 <= length
            || 16 + view.getUint16(start + 14, !little) * 6 <= length)) {
          add("PrintIMVersion", String.fromCharCode(raw[8]!, raw[9]!, raw[10]!, raw[11]!), "PrintIM", base + start + 8);
        }
        if (name === "MakerNote") {
          const signature = new TextDecoder().decode(raw.subarray(0, 10));
          let maker: Directory | undefined;
          if (make === "Canon") maker = { ...directory, offset: start, group: "Canon", names: canonTags };
          else if (signature.startsWith("Nikon\0") && raw[6] === 2) {
            const embedded = header(raw.subarray(10));
            maker = { ...embedded, offset: embedded.view.getUint32(4, embedded.little), base: base + start + 10, group: "Nikon", names: nikonTags, depth: directory.depth + 1 };
          } else if (make.startsWith("NIKON") && !signature.startsWith("Nikon")) {
            maker = { ...directory, offset: start, group: "Nikon", names: nikonTags };
          } else if (signature.startsWith("FUJIFILM")) {
            const view = new DataView(raw.buffer, raw.byteOffset, raw.length);
            if (raw.length < 12) throw new Error("Truncated FujiFilm MakerNote");
            maker = { data: raw, view, little: true, offset: view.getUint32(8, true), base: base + start, group: "FujiFilm", names: fujiTags, depth: directory.depth + 1 };
          }
          if (maker) { resources.admit("retained", 128); yield maker; }
        }
        continue;
      } else {
        for (let i = 0; i < count; i++) {
          const p = start + i * width;
          let number: number;
          if (type === 5 || type === 10) {
            const numerator = type === 5 ? view.getUint32(p, little) : view.getInt32(p, little);
            const denominator = type === 5 ? view.getUint32(p + 4, little) : view.getInt32(p + 4, little);
            // ExifTool GetRational64u/GetRational64s retain 10 significant digits.
            number = denominator ? Number((numerator / denominator).toPrecision(10)) : 0;
          } else if (type === 3) number = view.getUint16(p, little);
          else if (type === 8) number = view.getInt16(p, little);
          else if (type === 4 || type === 13) number = view.getUint32(p, little);
          else if (type === 9) number = view.getInt32(p, little);
          else if (type === 11) number = view.getFloat32(p, little);
          else if (type === 12) number = view.getFloat64(p, little);
          else if (type === 6) number = view.getInt8(p);
          else number = view.getUint8(p);
          numbers.push(number);
        }
        value = numbers.map(decimal).join(" ");
        if (["ShutterSpeedValue", "ApertureValue", "MaxApertureValue"].includes(name) && numbers.length === 1) {
          value = decimal(2 ** (numbers[0]! / (name === "ShutterSpeedValue" ? -1 : 2)));
        }
      }
      if (verbose) {
        resources.admit("work", length * 4 + value.length);
        resources.admit("retained", length * 32 + value.length * 2 + 256);
        let rawValue = value;
        if (type === 5 || type === 10) {
          const fractions: string[] = [];
          for (let i = 0; i < count; i++) {
            const p = start + i * width;
            fractions.push((type === 5 ? view.getUint32(p, little) : view.getInt32(p, little)) + "/" + (type === 5 ? view.getUint32(p + 4, little) : view.getInt32(p + 4, little)));
          }
          rawValue = numbers.map(decimal).join(" ") + " (" + fractions.join(" ") + ")";
        }
        verbose(indent + "| " + index + ")  " + name + " = " + rawValue + "\n");
      }
      if (name === "Make") make = value;
      if (group === "GPS") { gps.set(id, { value, numbers, start }); continue; }
      if (name === "ThumbnailOffset") { thumbnailOffset = numbers[0] ?? 0; value = String(base + thumbnailOffset); }
      if (name === "ThumbnailLength") thumbnailLength = numbers[0] ?? 0;
      let printValue = exifPrintConversions[name]?.[Number(value)];
      if (group === "Nikon" && name === "ColorMode" && value === "COLOR") printValue = "Color";
      if (group === "FujiFilm" && name === "Sharpness" && value === "3") printValue = "0 (normal)";
      if (group === "Nikon" && name === "Quality" && type === 2) {
        // Nikon.pm FormatString trims padding and title-cases words with vowels,
        // preserving RAW and non-words. Keep the stored value for -n and #.
        resources.admit("work", value.length * 4);
        resources.admit("retained", value.length * 64 + 128);
        resources.admit("decoded", value.length * 2);
        const text = value.trimEnd();
        const characters = text.split("");
        for (let start = 0; start < text.length;) {
          let end = start, vowel = false;
          while (end < text.length && text[end]! >= "A" && text[end]! <= "Z") {
            if ("AEIOUY".includes(text[end]!)) vowel = true;
            end++;
          }
          const previous = text[start - 1] ?? "";
          const boundary = !previous || !(previous >= "a" && previous <= "z" || previous >= "0" && previous <= "9" || previous === "_");
          if (boundary && vowel && text.slice(start, end) !== "RAW" && text.slice(start, end) !== "AF") {
            for (let index = start + 1; index < end; index++) characters[index] = text[index]!.toLowerCase();
          }
          start = end > start ? end : start + 1;
        }
        printValue = characters.join("");
      }
      if (name === "ISO") printValue = value.replaceAll(" ", ", ");
      if ((names === exifTags || names === stimTags) && exifPrintConversions[name] && printValue === undefined) {
        printValue = `Unknown (${name === "Flash" ? "0x" + Number(value).toString(16) : value})`;
      }
      if (name === "InteropIndex" && Object.hasOwn(interopIndexes, value)) printValue = interopIndexes[value];
      if (name === "ExposureTime" || name === "ShutterSpeedValue") {
        printValue = printExposureTime(Number(value));
      }
      if (name === "ExposureCompensation") {
        // Exif.pm PrintFraction biases toward integers before testing halves/thirds.
        const bias = Number(value) * 1.00001;
        printValue = "0";
        if (bias) {
          const sign = bias < 0 ? "-" : "+", magnitude = Math.abs(bias);
          const denominator = [1, 2, 3].find(part => Math.trunc(magnitude * part) / (magnitude * part) > 0.999);
          if (denominator) {
            printValue = sign + Math.trunc(magnitude * denominator) + (denominator === 1 ? "" : "/" + denominator);
          } else {
            const rounded = Number(magnitude.toPrecision(3));
            if (rounded < 0.0001) {
              const [mantissa, exponent] = rounded.toExponential().split("e-");
              printValue = sign + mantissa + "e-" + exponent!.padStart(2, "0");
            } else printValue = sign + rounded;
          }
        }
      }
      if (name === "ApertureValue" || name === "MaxApertureValue") printValue = Number(value).toFixed(1);
      if (name === "FocalLength") printValue = Number(value).toFixed(1) + " mm";
      if (name === "LensInfo" && numbers.length === 4) {
        const [minFocal, maxFocal, minAperture, maxAperture] = value.split(" ");
        printValue = minFocal + (numbers[1] && maxFocal !== minFocal ? "-" + maxFocal : "")
          + "mm f/" + minAperture + (numbers[3] && maxAperture !== minAperture ? "-" + maxAperture : "");
      }
      if (name === "FocalLengthIn35mmFormat") printValue = value + " mm";
      if (name === "SubjectDistance") printValue = value + " m";
      if (name === "FNumber" && Number(value) > 0) printValue = Number(value).toFixed(Number(value) < 1 ? 2 : 1);
      if (name === "ColorSpace") printValue = value === "1" ? "sRGB" : value === "65535" ? "Uncalibrated" : undefined;
      add(name, value, group, base + start, { id, ...(printValue === undefined ? {} : { printValue }) });
    }
    if (end + 4 <= data.length) layout?.(base + end, 4, "Next IFD");
    for (const [id, tag] of gps) {
      let value = tag.value, printValue = exifPrintConversions[gpsTags[id]!]?.[Number(value)];
      if (id === 0) {
        resources.admit("work", value.length);
        resources.admit("retained", value.length * 2);
        printValue = value.replaceAll(" ", ".");
      }
      if ([2, 4, 20, 22].includes(id) && tag.numbers.length === 3) {
        const [degrees, minutes, seconds] = tag.numbers as [number, number, number];
        const ref = gps.get(id - 1)?.value;
        value = decimal((degrees + minutes / 60 + seconds / 3600) * (ref === "S" || ref === "W" ? -1 : 1));
        const hundredths = Math.round(Math.abs(Number(value)) * 360000);
        const wholeDegrees = Math.floor(hundredths / 360000), remainder = hundredths % 360000;
        printValue = `${wholeDegrees} deg ${Math.floor(remainder / 6000)}' ${((remainder % 6000) / 100).toFixed(2)}"${ref ? " " + ref : ""}`;
      } else if (id === 6 && gps.get(5)?.value === "1") value = decimal(-Number(value));
      else if (id === 7 && tag.numbers.length === 3) value = tag.numbers.map(number => decimal(number).padStart(2, "0")).join(":");
      if (id === 1 || id === 3 || id === 19 || id === 21) printValue = ({ N: "North", S: "South", E: "East", W: "West" } as Record<string, string>)[value];
      add(gpsTags[id]!, value, "GPS", base + tag.start, { id, ...(printValue === undefined ? {} : { printValue }) });
    }
    if (thumbnailOffset && thumbnailLength) {
      if (thumbnailOffset > data.length || thumbnailLength > data.length - thumbnailOffset) throw new Error("Truncated EXIF thumbnail");
      add("ThumbnailImage", `(Binary data ${thumbnailLength} bytes, use -b option to extract)`, group, base + thumbnailOffset,
        { raw: data.subarray(thumbnailOffset, thumbnailOffset + thumbnailLength), binary: true });
    }
    if (group === "IFD0" || group === "IFD1" || group.startsWith("IFD")) {
      const next = view.getUint32(end, little);
      if (next) { resources.admit("retained", 128); yield { ...directory, offset: next, group: "IFD" + (Number(group.slice(3)) + 1) }; }
    }
  }
  resources.admit("retained", 512);
  const stack = [readDirectory({ ...root, offset: root.view.getUint32(4, root.little), ...table, base: absolute, depth: 0 })];
  while (stack.length) {
    const next = stack[stack.length - 1]!.next();
    if (next.done) stack.pop();
    else {
      resources.admit("retained", 512);
      stack.push(readDirectory(next.value));
    }
  }
}
