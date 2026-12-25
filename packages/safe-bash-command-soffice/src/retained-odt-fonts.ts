import type { SofficeSnapshot } from "./retained-input.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { OfficeElement } from "./retained-office-xml.js";
import { OfficeXml, SpanMap } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";

export type OdtTextTransform = "none" | "uppercase" | "lowercase" | "capitalize";

type OdtFontRelief = "none" | "embossed" | "engraved";

// ODF automatic positions use Writer's reserved +/-101 values.
interface OdtTextPosition {offset: number; scale: number; namedStyle?: boolean}

/** Style names and inheritance records remain in caller-owned paged storage. */
export async function retainOdtFonts(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  let presentation = false;
  for await (const ignored of content.elements(0, content.count, ["presentation"], true, true)) { presentation = true; break; }
  const paragraphs = new SpanMap(storage, signal), spans = new SpanMap(storage, signal);
  const contentFaces = new SpanMap(storage, signal), styleFaces = new SpanMap(storage, signal);
  const namedStyles = new IntegerTable(storage);
  let count = 0;
  const defaults: {westernLanguage?: SofficeSnapshot; westernCountry?: SofficeSnapshot; asianLanguage?: SofficeSnapshot; asianCountry?: SofficeSnapshot; complexLanguage?: SofficeSnapshot; complexCountry?: SofficeSnapshot; turkishCase?: boolean; textTransform?: OdtTextTransform; smallCaps?: boolean; horizontalScale?: number; autoKerning?: boolean; characterSpacing?: number; relief?: OdtFontRelief; shadow?: boolean; outline?: boolean; hidden?: boolean; textPosition?: OdtTextPosition; size?: number; complexSize?: number; asianSize?: number; complexBold?: boolean; complexItalic?: boolean; asianBold?: boolean; asianItalic?: boolean; bold?: boolean; italic?: boolean; strikeWords?: boolean; underlineWords?: boolean; overlineWords?: boolean; combine?: boolean; rotation?: boolean | 270; emphasis?: number; overline?: boolean | "wave" | "double-wave" | "dotted" | "dash" | "long-dash" | "dot-dash" | "dot-dot-dash" | "bold" | "double"; underline?: boolean | number; strike?: boolean | "double" | "bold" | "/" | "X"; complexFace?: SofficeSnapshot; face?: SofficeSnapshot; asianFace?: SofficeSnapshot} = {};
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const value = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 64) return undefined;
    let result = "";
    for await (const bytes of owner.xml.value(range, true)) result += new TextDecoder().decode(bytes);
    return result;
  };
  // DOCX names remain source spans, including unavailable fonts. Select the first
  // CSS family without splitting a quoted name at an embedded comma.
  const face = async (owner: OfficeXml, element: OfficeElement, attribute = "font-family"): Promise<SofficeSnapshot | undefined> => {
    const range = await owner.attribute(element, attribute);
    if (!range) return undefined;
    const position = storage.allocate(0);
    let length = 0;
    for await (const bytes of owner.xml.value(range, true)) {
      signal.throwIfAborted(); await storage.append(bytes); length += bytes.length;
    }
    let first = -1, last = 0, quote = 0;
    for (let offset = 0; offset < length; offset += 16384) {
      signal.throwIfAborted();
      const bytes = await storage.read(position + offset, Math.min(16384, length - offset));
      for (let index = 0; index < bytes.length; index++) {
        const byte = bytes[index]!, at = offset + index;
        const space = byte === 32 || byte === 9 || byte === 10 || byte === 13;
        if (first < 0) {
          if (space) continue;
          quote = byte === 34 || byte === 39 ? byte : 0;
          first = at + Number(Boolean(quote));
          if (quote) { last = first; continue; }
        } else if (quote && byte === quote) return at > first ? {position: position + first, size: at - first} : undefined;
        if (!quote && byte === 44) return last > first ? {position: position + first, size: last - first} : undefined;
        if (quote || !space) last = at + 1;
      }
    }
    return first >= 0 && last > first ? {position: position + first, size: last - first} : undefined;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const declaration of owner.elements(0, owner.count, ["font-face"], true)) {
      const name = await key(owner, declaration, "name"), family = await face(owner, declaration);
      if (name && family) await (owner === content ? contentFaces : styleFaces).set(name, family);
    }
  }
  const font = async (owner: OfficeXml, element: OfficeElement) => {
    const result: {westernLanguage?: SofficeSnapshot; westernCountry?: SofficeSnapshot; asianLanguage?: SofficeSnapshot; asianCountry?: SofficeSnapshot; complexLanguage?: SofficeSnapshot; complexCountry?: SofficeSnapshot; turkishCase?: boolean; sizeDelta?: number; sizePercent?: number; textTransform?: OdtTextTransform; smallCaps?: boolean; horizontalScale?: number; autoKerning?: boolean; characterSpacing?: number; relief?: OdtFontRelief; shadow?: boolean; outline?: boolean; hidden?: boolean; textPosition?: OdtTextPosition; size?: number; complexSize?: number; asianSize?: number; complexBold?: boolean; complexItalic?: boolean; asianBold?: boolean; asianItalic?: boolean; bold?: boolean; italic?: boolean; strikeWords?: boolean; underlineWords?: boolean; overlineWords?: boolean; combine?: boolean; rotation?: boolean | 270; emphasis?: number; overline?: boolean | "wave" | "double-wave" | "dotted" | "dash" | "long-dash" | "dot-dash" | "dot-dot-dash" | "bold" | "double"; underline?: boolean | number; strike?: boolean | "double" | "bold" | "/" | "X"; complexFace?: SofficeSnapshot; face?: SofficeSnapshot; asianFace?: SofficeSnapshot} = {};
    for await (const properties of owner.elements(element.open + 1, element.end, ["text-properties"], true)) {
      const name = await key(owner, properties, "font-name");
      const family = (name ? await (owner === content ? contentFaces : styleFaces).get(name) : undefined) ?? await face(owner, properties);
      if (family) result.face = family;
      const complexName = await key(owner, properties, "font-name-complex");
      const complexFamily = (complexName ? await (owner === content ? contentFaces : styleFaces).get(complexName) : undefined) ?? await face(owner, properties, "font-family-complex");
      if (complexFamily) result.complexFace = complexFamily;
      const asianName = await key(owner, properties, "font-name-asian");
      const asianFamily = (asianName ? await (owner === content ? contentFaces : styleFaces).get(asianName) : undefined) ?? await face(owner, properties, "font-family-asian");
      if (asianFamily) result.asianFace = asianFamily;
      // An authored language without a country is regionless, not the parent region.
      for (const [languageAttribute, countryAttribute, languageProperty, countryProperty, rfcAttribute, scriptAttribute] of [
        ["language", "country", "westernLanguage", "westernCountry", "rfc-language-tag", "script"],
        ["language-asian", "country-asian", "asianLanguage", "asianCountry", "rfc-language-tag-asian", "script-asian"],
        ["language-complex", "country-complex", "complexLanguage", "complexCountry", "rfc-language-tag-complex", "script-complex"]
      ] as const) {
        const rfcLanguage = rfcAttribute && await value(owner, properties, rfcAttribute);
        const tag = rfcLanguage && rfcLanguage !== "none" ? rfcLanguage : undefined;
        let languageValue = tag ?? await value(owner, properties, languageAttribute);
        if (languageProperty === "westernLanguage" && languageValue !== undefined) result.turkishCase = languageValue.split("-", 1)[0]!.toLowerCase() === "tr";
        // A full tag occupies the existing language span; it must not acquire
        // the authored or inherited pair's country suffix.
        const country = tag ? "none" : await value(owner, properties, countryAttribute) ?? (languageValue ? "none" : undefined);
        if (!tag && scriptAttribute && languageValue && languageValue !== "none") {
          const script = await value(owner, properties, scriptAttribute);
          if (script && script !== "none") {
            try {
              const locale = new Intl.Locale(languageValue + (country && country !== "none" ? `-${country}` : ""));
              const scripted = new Intl.Locale(locale, {script});
              // Word's complex-script defaults can differ from Intl's likely
              // scripts, so retain the explicit choice in this channel.
              // Other channels keep their ordinary default-script aliases.
              if (languageProperty === "complexLanguage" || scripted.script !== locale.maximize().script) languageValue += `-${scripted.script}`;
            } catch (error) {
              if (!(error instanceof RangeError)) throw error;
            }
          }
        }
        for (const [property, text] of [[languageProperty, languageValue], [countryProperty, country]] as const) if (text) {
          const bytes = new TextEncoder().encode(text);
          result[property] = {position: await storage.append(bytes), size: bytes.length};
        }
      }
      const transform = await value(owner, properties, "text-transform");
      if (transform === "uppercase" || transform === "lowercase" || transform === "capitalize" || transform === "none") result.textTransform = transform;
      const variant = await value(owner, properties, "font-variant");
      if (variant === "small-caps" || variant === "normal") result.smallCaps = variant === "small-caps";
      const scale = await value(owner, properties, "text-scale");
      const percent = scale?.endsWith("%") ? Number(scale.slice(0, -1)) : NaN;
      if (Number.isInteger(percent) && percent > 0 && percent <= 32767) result.horizontalScale = percent;
      const kerning = await value(owner, properties, "letter-kerning");
      if (kerning === "true" || kerning === "false") result.autoKerning = kerning === "true";
      const spacing = await value(owner, properties, "letter-spacing");
      if (spacing !== undefined) {
        const twips = spacing === "normal" ? 0 : Math.round(odtLength(spacing) * 20);
        if (!Number.isSafeInteger(twips) || twips < -2147483648 || twips > 2147483647) throw new Error("Invalid ODT character spacing");
        result.characterSpacing = twips;
      }
      const relief = await value(owner, properties, "font-relief");
      if (relief === "none" || relief === "embossed" || relief === "engraved") result.relief = relief;
      const shadow = await value(owner, properties, "text-shadow");
      if (shadow) result.shadow = shadow !== "none";
      const outline = await value(owner, properties, "text-outline");
      if (outline === "true" || outline === "false") result.outline = outline === "true";
      const display = await value(owner, properties, "display");
      if (display === "none" || display === "true") result.hidden = display === "none";
      for (const [attribute, property] of [["font-weight", "bold"], ["font-weight-asian", "asianBold"], ["font-weight-complex", "complexBold"]] as const) {
        const weight = await value(owner, properties, attribute);
        if (weight === "bold" || weight === "normal") result[property] = weight === "bold";
        else if (weight && ["100", "200", "300", "400", "500", "600", "700", "800", "900"].includes(weight)) result[property] = Number(weight) >= 600;
      }
      for (const [attribute, property] of [["font-style", "italic"], ["font-style-asian", "asianItalic"], ["font-style-complex", "complexItalic"]] as const) {
        const posture = await value(owner, properties, attribute);
        if (posture === "italic" || posture === "oblique") result[property] = true;
        else if (posture === "normal") result[property] = false;
      }
      const combine = await value(owner, properties, "text-combine");
      if (combine === "lines" || combine === "none") result.combine = combine === "lines";
      const rotation = await value(owner, properties, "text-rotation-angle");
      if (rotation === "270") result.rotation = 270;
      else if (rotation === "90" || rotation === "0") result.rotation = rotation === "90";
      const emphasize = await value(owner, properties, "text-emphasize");
      if (emphasize === "none") result.emphasis = 0;
      else if (emphasize === "dot" || emphasize === "dot above" || emphasize === "above dot") result.emphasis = 1;
      else if (emphasize === "circle above") result.emphasis = 2;
      else if (emphasize === "accent above") result.emphasis = 3;
      else if (emphasize === "dot below") result.emphasis = 4;
      else if (emphasize === "circle below") result.emphasis = 6;
      else if (emphasize === "disc above") result.emphasis = 7;
      else if (emphasize === "disc below") result.emphasis = 8;
      else if (emphasize === "accent below") result.emphasis = 9;
      const overlineStyle = await value(owner, properties, "text-overline-style");
      const overlineType = await value(owner, properties, "text-overline-type");
      const overlineWidth = await value(owner, properties, "text-overline-width");
      // Writer merges positive local style and type before inheritance.
      if (overlineStyle === "solid" && overlineType === "none" && overlineWidth === "auto") result.overline = true;
      else if (overlineStyle === "none" && (overlineType === "single" || overlineType === "double") && overlineWidth === "auto") result.overline = overlineType === "double" ? "double" : true;
      else if (overlineStyle === "none" && overlineType === "none" && overlineWidth === "bold") result.overline = "bold";
      else if (overlineStyle === "none" || overlineType === "none") result.overline = false;
      else if ((overlineStyle === "dotted" || overlineStyle === "dash" || overlineStyle === "long-dash" || overlineStyle === "dot-dash" || overlineStyle === "dot-dot-dash") && (overlineType === undefined || overlineType === "single")
        && (overlineWidth === undefined || overlineWidth === "auto")) result.overline = overlineStyle;
      else if (overlineStyle === "solid" && overlineType === "single" && overlineWidth === "thick") result.overline = "bold";
      else if (overlineStyle === "solid" && (overlineType === undefined || overlineType === "single")
        && (overlineWidth === undefined || overlineWidth === "auto" || overlineWidth === "bold" || overlineType === "single" && (overlineWidth === "thin" || overlineWidth === "medium"))) result.overline = overlineWidth === "bold" ? "bold" : true;
      else if (overlineStyle === "solid" && overlineType === "double"
        && (overlineWidth === undefined || overlineWidth === "auto")) result.overline = "double";
      else if (overlineStyle === "wave" && (overlineType === undefined || overlineType === "single" || overlineType === "double")
        && (overlineWidth === undefined || overlineWidth === "auto")) result.overline = overlineType === "double" ? "double-wave" : "wave";
      const overlineMode = await value(owner, properties, "text-overline-mode");
      if (overlineMode === "skip-white-space" || overlineMode === "continuous") result.overlineWords = overlineMode === "skip-white-space";
      const underlineMode = await value(owner, properties, "text-underline-mode");
      if (underlineMode === "skip-white-space" || underlineMode === "continuous") result.underlineWords = underlineMode === "skip-white-space";
      const underlineStyle = await value(owner, properties, "text-underline-style");
      const underlineType = await value(owner, properties, "text-underline-type");
      const underlineWidth = await value(owner, properties, "text-underline-width");
      // Writer merges a local positive type with style=none before inheritance.
      if (underlineStyle === "none" && (underlineType === "single" || underlineType === "double")
        && (underlineWidth === undefined || underlineWidth === "auto")) result.underline = underlineType === "double" ? 2 : true;
      else if (underlineStyle === "solid" && underlineType === "none" && underlineWidth === "auto") result.underline = true;
      else if (underlineStyle === "none" && underlineType === "none" && underlineWidth === "bold") result.underline = 10;
      else if (underlineStyle === "none" || underlineType === "none") result.underline = false;
      else if (underlineStyle === "solid" || underlineStyle === undefined && (underlineType === "single" || underlineType === "double")) result.underline = underlineType === "double" ? 2 : underlineWidth === "bold" || underlineStyle === "solid" && underlineType === "single" && underlineWidth === "thick" ? 10 : true;
      else if (underlineStyle === "wave") result.underline = underlineType === "double" ? 17 : underlineWidth === "bold" ? 16 : 4;
      else if (underlineStyle === "dotted") result.underline = underlineWidth === "bold" ? 12 : 5;
      else if (underlineStyle === "dash") result.underline = underlineWidth === "bold" ? 11 : 6;
      else if (underlineStyle === "dot-dash") result.underline = underlineWidth === "bold" ? 15 : 7;
      else if (underlineStyle === "dot-dot-dash") result.underline = underlineWidth === "bold" ? 14 : 8;
      else if (underlineStyle === "long-dash") result.underline = underlineWidth === "bold" ? 9 : 13;
      else if (underlineStyle === undefined && underlineType === undefined) {
        if (underlineWidth === "bold") result.underline = 10;
        else if (underlineWidth === "auto") result.underline = false;
        else if (underlineWidth === undefined && !presentation) {
          const color = await value(owner, properties, "text-underline-color");
          if (color === "font-color" || color?.length === 7 && color[0] === "#" && Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char))) result.underline = false;
        }
      }
      const strikeMode = await value(owner, properties, "text-line-through-mode");
      if (strikeMode === "skip-white-space" || strikeMode === "continuous") result.strikeWords = strikeMode === "skip-white-space";
      const strikeStyle = await value(owner, properties, "text-line-through-style");
      const strikeType = await value(owner, properties, "text-line-through-type");
      const strikeWidth = await value(owner, properties, "text-line-through-width");
      // Writer merges explicit local style and type before inheritance.
      if (strikeStyle === "solid" && strikeType === "none" && strikeWidth === "auto") result.strike = true;
      else if (strikeStyle === "none" && (strikeType === "single" || strikeType === "double") && strikeWidth === "auto") result.strike = strikeType === "double" ? "double" : true;
      else if (strikeStyle === "none" && strikeType === "none" && strikeWidth === "bold") result.strike = "bold";
      else if (strikeStyle === "none" || strikeType === "none") result.strike = false;
      else if (strikeStyle === "solid" || strikeStyle === "dot-dash" || strikeStyle === "dot-dot-dash" || strikeStyle === "wave" || strikeStyle === "long-dash" || strikeStyle === "dash" || strikeStyle === "dotted" || strikeStyle === undefined && (strikeType === "single" || strikeType === "double")) result.strike = strikeType === "double" ? "double" : strikeWidth === "bold" ? "bold" : true;
      else if (strikeStyle === undefined && strikeType === undefined) {
        if (strikeWidth === "bold") result.strike = "bold";
        else if (strikeWidth === "auto") result.strike = false;
      }
      const strikeText = await value(owner, properties, "text-line-through-text");
      if (strikeText === "/" || strikeText === "X") result.strike = strikeText;
      const position = await value(owner, properties, "text-position");
      if (position) {
        // Literal-space tokens are significant; Writer imports only the first two.
        const parts = position.split(" ", 2);
        // Writer stops at the first %, including before referenced tabs/newlines.
        let offset = parts[0] === "super" ? 101 : parts[0] === "sub" ? -101
          : parts[0]?.includes("%") && !parts[0].startsWith("+") ? Number(parts[0].slice(0, parts[0].indexOf("%"))) : parts[0] === "0" ? 0 : NaN;
        // Writer imports integer percentages, rounding ties away from zero.
        offset = Math.sign(offset) * Math.round(Math.abs(offset));
        const scale = parts[1] === "" ? 0 : parts[1]?.endsWith("%") && !parts[1].startsWith("+") ? Math.round(Number(parts[1].slice(0, -1))) : parts.length === 1 ? (offset === 0 ? 100 : 58) : NaN;
        const hasOffset = Number.isInteger(offset) && (Math.abs(offset) <= 100 || parts[0] === "sub" || parts[0] === "super");
        const hasScale = Number.isFinite(scale) && scale >= 0 && scale <= 100;
        // The fields import independently. Neither importing preserves inheritance.
        if (hasOffset || hasScale) result.textPosition = {offset: hasOffset ? offset : 0, scale: hasScale ? scale : 100};
      }
      const relative = await value(owner, properties, "font-size-rel");
      if (relative !== undefined) result.sizeDelta = odtLength(relative);
      for (const [attribute, property] of [["font-size", "size"], ["font-size-asian", "asianSize"], ["font-size-complex", "complexSize"]] as const) {
        const raw = await value(owner, properties, attribute);
        if (!raw) continue;
        if (raw.endsWith("%")) {
          const number = raw.slice(0, -1);
          const percent = Number(number);
          if (property === "size" && number && [...number].every(c => c === "." || c >= "0" && c <= "9") && Number.isFinite(percent) && percent > 0) result.sizePercent = percent;
          continue;
        }
        const units: Record<string, number> = {pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12};
        const number = raw.slice(0, -2);
        if (!number || [...number].some(c => c !== "." && (c < "0" || c > "9"))) continue;
        const points = Number(number) * (units[raw.slice(-2)] ?? NaN);
        // Writer imports CharHeight as float, then rounds to integer twips.
        if (Number.isFinite(points) && points > 0) result[property] = Math.floor(Math.fround(Math.max(1, points)) * 20 + 0.5) / 20;
      }
    }
    return result;
  };
  for (const owner of [styles, content]) if (owner) {
    // styles.xml can also contain automatic styles; retain container identity.
    for await (const section of owner.elements(0, owner.count, ["styles"]))
      for await (const style of owner.elements(section.open + 1, section.end, ["style"], true))
        await namedStyles.set(BigInt(style.first + (owner === styles ? content.count : 0)), 1n);
    for await (const element of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      const family = await value(owner, element, "family");
      if (family !== "paragraph" && family !== "text") continue;
      if (await owner.name(element.name) === "default-style") {
        if (family === "paragraph") Object.assign(defaults, await font(owner, element));
        continue;
      }
      const name = await key(owner, element, "name");
      if (name) {
        await (family === "paragraph" ? paragraphs : spans).set(name, {position: element.first + (owner === styles ? content.count : 0), size: element.end + 1 - element.first});
        count++;
      }
    }
  }
  return async (element: OfficeElement, family: "paragraph" | "text", inherited?: {westernLanguage?: SofficeSnapshot | undefined; westernCountry?: SofficeSnapshot | undefined; asianLanguage?: SofficeSnapshot | undefined; asianCountry?: SofficeSnapshot | undefined; complexLanguage?: SofficeSnapshot | undefined; complexCountry?: SofficeSnapshot | undefined; turkishCase?: boolean | undefined; textTransform?: OdtTextTransform | undefined; smallCaps?: boolean | undefined; horizontalScale?: number | undefined; autoKerning?: boolean | undefined; characterSpacing?: number | undefined; relief?: OdtFontRelief | undefined; shadow?: boolean | undefined; outline?: boolean | undefined; hidden?: boolean | undefined; textPosition?: OdtTextPosition | undefined; size: number | undefined; complexSize?: number | undefined; asianSize?: number | undefined; complexBold?: boolean | undefined; complexItalic?: boolean | undefined; asianBold?: boolean | undefined; asianItalic?: boolean | undefined; bold: boolean | undefined; italic: boolean | undefined; strikeWords?: boolean | undefined; underlineWords?: boolean | undefined; overlineWords?: boolean | undefined; combine?: boolean | undefined; rotation?: boolean | 270 | undefined; emphasis?: number | undefined; overline?: boolean | "wave" | "double-wave" | "dotted" | "dash" | "long-dash" | "dot-dash" | "dot-dot-dash" | "bold" | "double" | undefined; underline?: boolean | number | undefined; strike?: boolean | "double" | "bold" | "/" | "X" | undefined; face?: SofficeSnapshot | undefined; asianFace?: SofficeSnapshot | undefined; complexFace?: SofficeSnapshot | undefined}, source = content, paragraphMark = false) => {
    let westernLanguage: SofficeSnapshot | undefined, westernCountry: SofficeSnapshot | undefined, asianLanguage: SofficeSnapshot | undefined, asianCountry: SofficeSnapshot | undefined, complexLanguage: SofficeSnapshot | undefined, complexCountry: SofficeSnapshot | undefined;
    let turkishCase: boolean | undefined, textTransform: OdtTextTransform | undefined, smallCaps: boolean | undefined, horizontalScale: number | undefined, autoKerning: boolean | undefined, characterSpacing: number | undefined, relief: OdtFontRelief | undefined, shadow: boolean | undefined, outline: boolean | undefined, hidden: boolean | undefined, textPosition: OdtTextPosition | undefined, size: number | undefined, complexSize: number | undefined, asianSize: number | undefined, complexBold: boolean | undefined, complexItalic: boolean | undefined, asianBold: boolean | undefined, asianItalic: boolean | undefined, bold: boolean | undefined, italic: boolean | undefined, strikeWords: boolean | undefined, underlineWords: boolean | undefined, overlineWords: boolean | undefined, combine: boolean | undefined, rotation: boolean | 270 | undefined, emphasis: number | undefined, overline: boolean | "wave" | "double-wave" | "dotted" | "dash" | "long-dash" | "dot-dash" | "dot-dot-dash" | "bold" | "double" | undefined, underline: boolean | number | undefined, strike: boolean | "double" | "bold" | "/" | "X" | undefined, face: SofficeSnapshot | undefined, asianFace: SofficeSnapshot | undefined, complexFace: SofficeSnapshot | undefined;
    let sizeScale = 1, sizeDelta = 0, hasStyle = false, namedStyle = 0;
    let rtfBold: boolean | undefined, rtfItalic: boolean | undefined;
    let name = await key(source, element, "style-name");
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const record = await (family === "paragraph" ? paragraphs : spans).get(name);
      if (!record) break;
      // Automatic text styles retain the first named parent as CharStyleName.
      if (!namedStyle) namedStyle = family === "text" && await namedStyles.get(BigInt(record.position)) === 1n ? record.position + 1 : 0;
      hasStyle = true;
      if (visited >= count) throw new Error("Invalid ODT font style inheritance cycle");
      const owner = record.position >= content.count ? styles! : content;
      const first = record.position - (owner === styles ? content.count : 0);
      name = undefined;
      for await (const style of owner.elements(first, first + record.size, ["style"], true)) {
        const resolved = await font(owner, style);
        // RTF marks inherit named/default paragraph styles, not automatic run overrides.
        if (family === "paragraph" && (rtfBold === undefined || rtfItalic === undefined) && await namedStyles.get(BigInt(record.position)) === 1n) {
          rtfBold ??= resolved.bold;
          rtfItalic ??= resolved.italic;
        }
        // RTF mark family/size keep named/default origins; automatic overrides
        // still format visible runs through the ordinary resolution path.
        if (paragraphMark && await namedStyles.get(BigInt(record.position)) !== 1n) {
          delete resolved.face;
          delete resolved.size;
        }
        if (size === undefined) {
          if (resolved.size !== undefined) size = resolved.size * sizeScale + sizeDelta;
          else if (family === "paragraph" && (resolved.sizeDelta !== undefined || resolved.sizePercent !== undefined) && await namedStyles.get(BigInt(record.position)) === 1n) {
            // Walking toward the parent composes child adjustments around its size.
            if (resolved.sizeDelta !== undefined) sizeDelta += resolved.sizeDelta * sizeScale;
            else if (resolved.sizePercent !== undefined) sizeScale *= resolved.sizePercent / 100;
          }
          if (!Number.isFinite(sizeDelta) || !Number.isFinite(size ?? sizeScale) || (size ?? sizeScale) <= 0) throw new Error("Invalid ODT font size");
        }
        complexSize ??= resolved.complexSize;
        asianSize ??= resolved.asianSize;
        complexBold ??= resolved.complexBold;
        complexItalic ??= resolved.complexItalic;
        asianBold ??= resolved.asianBold;
        asianItalic ??= resolved.asianItalic;
        westernLanguage ??= resolved.westernLanguage; westernCountry ??= resolved.westernCountry;
        asianLanguage ??= resolved.asianLanguage; asianCountry ??= resolved.asianCountry;
        complexLanguage ??= resolved.complexLanguage; complexCountry ??= resolved.complexCountry;
        turkishCase ??= resolved.turkishCase; textTransform ??= resolved.textTransform; smallCaps ??= resolved.smallCaps; horizontalScale ??= resolved.horizontalScale; autoKerning ??= resolved.autoKerning; characterSpacing ??= resolved.characterSpacing; relief ??= resolved.relief; shadow ??= resolved.shadow; outline ??= resolved.outline; hidden ??= resolved.hidden; textPosition ??= resolved.textPosition && {...resolved.textPosition, namedStyle: family === "text" && await namedStyles.get(BigInt(record.position)) === 1n}; bold ??= resolved.bold; italic ??= resolved.italic; face ??= resolved.face; complexFace ??= resolved.complexFace; asianFace ??= resolved.asianFace; strikeWords ??= resolved.strikeWords; underlineWords ??= resolved.underlineWords; overlineWords ??= resolved.overlineWords; combine ??= resolved.combine; rotation ??= resolved.rotation; emphasis ??= resolved.emphasis; overline ??= resolved.overline; underline ??= resolved.underline; strike ??= resolved.strike;
        // Complete automatic properties still need their named parent identity.
        if ((family === "text" ? namedStyle : rtfBold !== undefined && rtfItalic !== undefined) && westernLanguage !== undefined && westernCountry !== undefined && asianLanguage !== undefined && asianCountry !== undefined && complexLanguage !== undefined && complexCountry !== undefined && turkishCase !== undefined && textTransform !== undefined && smallCaps !== undefined && horizontalScale !== undefined && autoKerning !== undefined && characterSpacing !== undefined && relief !== undefined && shadow !== undefined && outline !== undefined && hidden !== undefined && textPosition !== undefined && size !== undefined && complexSize !== undefined && asianSize !== undefined && complexBold !== undefined && complexItalic !== undefined && asianBold !== undefined && asianItalic !== undefined && bold !== undefined && italic !== undefined && face !== undefined && complexFace !== undefined && asianFace !== undefined && strikeWords !== undefined && underlineWords !== undefined && overlineWords !== undefined && combine !== undefined && rotation !== undefined && emphasis !== undefined && overline !== undefined && underline !== undefined && strike !== undefined) return {hasStyle, namedStyle, hasStrike: family === "text" && strike !== undefined, hasUnderline: family === "text" && underline !== undefined, hasFontFamily: family === "text" && face !== undefined, hasFontSize: family === "text" && size !== undefined, rtfBold, rtfItalic, westernLanguage, westernCountry, asianLanguage, asianCountry, complexLanguage, complexCountry, turkishCase, textTransform, smallCaps, horizontalScale, autoKerning, characterSpacing, relief, shadow, outline, hidden, textPosition, size, complexSize, asianSize, complexBold, complexItalic, asianBold, asianItalic, bold, italic, face, complexFace, asianFace, strikeWords, underlineWords, overlineWords, combine, rotation, emphasis, overline, underline, strike};
        name = await key(owner, style, "parent-style-name");
      }
    }
    const hasFontSize = family === "text" && size !== undefined;
    const baseSize = inherited?.size ?? (family === "paragraph" ? defaults.size : undefined);
    size ??= baseSize === undefined ? undefined : baseSize * sizeScale + sizeDelta;
    if (size !== undefined && (!Number.isFinite(size) || size <= 0)) throw new Error("Invalid ODT font size");
    return {hasStyle, namedStyle, hasStrike: family === "text" && strike !== undefined, hasUnderline: family === "text" && underline !== undefined, hasFontFamily: family === "text" && face !== undefined, hasFontSize, rtfBold: rtfBold ?? (family === "paragraph" ? defaults.bold : undefined), rtfItalic: rtfItalic ?? (family === "paragraph" ? defaults.italic : undefined), turkishCase: turkishCase ?? inherited?.turkishCase ?? (family === "paragraph" ? defaults.turkishCase : undefined), textTransform: textTransform ?? inherited?.textTransform ?? (family === "paragraph" ? defaults.textTransform : undefined), smallCaps: smallCaps ?? inherited?.smallCaps ?? (family === "paragraph" ? defaults.smallCaps : undefined), horizontalScale: horizontalScale ?? inherited?.horizontalScale ?? (family === "paragraph" ? defaults.horizontalScale : undefined), autoKerning: autoKerning ?? inherited?.autoKerning ?? (family === "paragraph" ? defaults.autoKerning : undefined), characterSpacing: characterSpacing ?? inherited?.characterSpacing ?? (family === "paragraph" ? defaults.characterSpacing : undefined), relief: relief ?? inherited?.relief ?? (family === "paragraph" ? defaults.relief : undefined), shadow: shadow ?? inherited?.shadow ?? (family === "paragraph" ? defaults.shadow : undefined), outline: outline ?? inherited?.outline ?? (family === "paragraph" ? defaults.outline : undefined), hidden: hidden ?? inherited?.hidden ?? (family === "paragraph" ? defaults.hidden : undefined), textPosition: textPosition ?? inherited?.textPosition ?? (family === "paragraph" ? defaults.textPosition : undefined), strike: strike ?? inherited?.strike ?? (family === "paragraph" ? defaults.strike : undefined),
      strikeWords: strikeWords ?? inherited?.strikeWords ?? (family === "paragraph" ? defaults.strikeWords : undefined),
      underlineWords: underlineWords ?? inherited?.underlineWords ?? (family === "paragraph" ? defaults.underlineWords : undefined),
      overlineWords: overlineWords ?? inherited?.overlineWords ?? (family === "paragraph" ? defaults.overlineWords : undefined),
      combine: combine ?? inherited?.combine ?? (family === "paragraph" ? defaults.combine : undefined),
      rotation: rotation ?? inherited?.rotation ?? (family === "paragraph" ? defaults.rotation : undefined),
      emphasis: emphasis ?? inherited?.emphasis ?? (family === "paragraph" ? defaults.emphasis : undefined),
      overline: overline ?? inherited?.overline ?? (family === "paragraph" ? defaults.overline : undefined),
      underline: underline ?? inherited?.underline ?? (family === "paragraph" ? defaults.underline : undefined),
      complexFace: complexFace ?? inherited?.complexFace ?? (family === "paragraph" ? defaults.complexFace : undefined),
      face: face ?? inherited?.face ?? (family === "paragraph" ? defaults.face : undefined),
      asianFace: asianFace ?? inherited?.asianFace ?? (family === "paragraph" ? defaults.asianFace : undefined),
      size,
      westernLanguage: westernLanguage ?? inherited?.westernLanguage ?? (family === "paragraph" ? defaults.westernLanguage : undefined),
      westernCountry: westernCountry ?? inherited?.westernCountry ?? (family === "paragraph" ? defaults.westernCountry : undefined),
      asianLanguage: asianLanguage ?? inherited?.asianLanguage ?? (family === "paragraph" ? defaults.asianLanguage : undefined),
      asianCountry: asianCountry ?? inherited?.asianCountry ?? (family === "paragraph" ? defaults.asianCountry : undefined),
      complexLanguage: complexLanguage ?? inherited?.complexLanguage ?? (family === "paragraph" ? defaults.complexLanguage : undefined),
      complexCountry: complexCountry ?? inherited?.complexCountry ?? (family === "paragraph" ? defaults.complexCountry : undefined),
      complexSize: complexSize ?? inherited?.complexSize ?? (family === "paragraph" ? defaults.complexSize : undefined),
      asianSize: asianSize ?? inherited?.asianSize ?? (family === "paragraph" ? defaults.asianSize : undefined),
      complexBold: complexBold ?? inherited?.complexBold ?? (family === "paragraph" ? defaults.complexBold : undefined),
      complexItalic: complexItalic ?? inherited?.complexItalic ?? (family === "paragraph" ? defaults.complexItalic : undefined),
      asianBold: asianBold ?? inherited?.asianBold ?? (family === "paragraph" ? defaults.asianBold : undefined),
      asianItalic: asianItalic ?? inherited?.asianItalic ?? (family === "paragraph" ? defaults.asianItalic : undefined),
      bold: bold ?? inherited?.bold ?? (family === "paragraph" ? defaults.bold : undefined),
      italic: italic ?? inherited?.italic ?? (family === "paragraph" ? defaults.italic : undefined)};
  };
}
