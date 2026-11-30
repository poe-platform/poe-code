import { SaxesParser } from "saxes";

const tiffNamespace = "http://ns.adobe.com/tiff/1.0/";
interface OrientationValue { start: number; end: number; value: number; }

/** Preserve packet bytes outside recognized TIFF orientation values. DTDs are never read. */
export function parseXmpOrientation(profile: Uint8Array): { text: string; values: OrientationValue[]; orientation: number | undefined } | undefined {
  try {
    const text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(profile);
    const parser = new SaxesParser({ xmlns: true });
    const values: OrientationValue[] = [];
    const attributes = new Map<string, { start: number; end: number }>();
    const stack: { start: number; text: string; orientation: boolean; child: boolean }[] = [];
    const add = (value: string, start: number, end: number) => {
      const trimmed = value.trim();
      if (trimmed.length === 1 && trimmed >= "1" && trimmed <= "8") values.push({ start, end, value: Number(trimmed) });
    };
    parser.on("doctype", () => { throw new Error("XMP DTDs are unsupported"); });
    parser.on("attribute", attribute => {
      const end = parser.position - 1;
      attributes.set(attribute.name, { start: text.lastIndexOf(text[end]!, end - 1) + 1, end });
    });
    parser.on("opentag", tag => {
      if (stack.length >= 64) throw new Error("XMP nesting exceeds 64 elements");
      if (stack.length) stack[stack.length - 1]!.child = true;
      for (const attribute of Object.values(tag.attributes)) {
        if (attribute.uri === tiffNamespace && attribute.local === "Orientation") {
          const span = attributes.get(attribute.name)!;
          add(attribute.value, span.start, span.end);
        }
      }
      attributes.clear();
      stack.push({ start: parser.position, text: "", orientation: tag.uri === tiffNamespace && tag.local === "Orientation", child: false });
    });
    const append = (value: string) => {
      const current = stack[stack.length - 1];
      if (current?.orientation) current.text += value;
    };
    parser.on("text", append);
    parser.on("cdata", append);
    parser.on("closetag", tag => {
      const current = stack.pop()!;
      if (current.orientation && !current.child && !tag.isSelfClosing) {
        add(current.text, current.start, text.lastIndexOf("</", parser.position - 1));
      }
    });
    parser.write(text).close();
    return { text, values, orientation: values[0]?.value };
  } catch {
    // An optional malformed profile must not prevent decoding the pixels.
    return undefined;
  }
}

export function syncXmpOrientation(profile: Uint8Array, orientation: number | undefined): Uint8Array {
  if (orientation === undefined || !Number.isInteger(orientation) || orientation < 1 || orientation > 8) return profile;
  const parsed = parseXmpOrientation(profile);
  if (!parsed) return profile;
  const changes = parsed.values.filter(value => value.value !== orientation).sort((a, b) => a.start - b.start);
  if (!changes.length) return profile;
  const parts: string[] = [];
  let offset = 0;
  for (const { start, end } of changes) {
    parts.push(parsed.text.slice(offset, start), String(orientation));
    offset = end;
  }
  parts.push(parsed.text.slice(offset));
  return new TextEncoder().encode(parts.join(""));
}
