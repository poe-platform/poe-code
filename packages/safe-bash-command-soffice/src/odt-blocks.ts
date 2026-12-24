import {resolveDocxLinkSync} from "./retained-docx-link.js";
import {odtTextAlignment} from "./odt-text-alignment.js";
import { docxRubyAlignment, type DocxRuby } from "./docx-ruby.js";
import {odtSoftEdgeRadius, softEdgePicture} from "./odt-picture-soft-edge.js";
import {odtPictureGlow} from "./odt-picture-glow.js";
import {odtPictureShadow} from "./odt-picture-shadow.js";
import {odtPictureDrawShadow} from "./odt-picture-draw-shadow.js";
import { invertPicturePixels } from "./odt-picture-inversion.js";
import {odfBorders} from "./odp-cell-borders.js";
import {odtPictureTone, applyPictureTone} from "./odt-picture-tone.js";
import { odtImageRotation } from "./odt-image-rotation.js";
import { odtFontFamily } from "./retained-odt-families.js";
import type { DocxFontFamily } from "./docx-run-font.js";
import { odtLowercase } from "./odt-lowercase.js";
import { odtLength } from "./odt-length.js";
import { odtCapitalize } from "./odt-capitalize.js";
import type { OdtTextTransform } from "./retained-odt-fonts.js";
import { docxDisplayUppercase } from "./docx-small-caps.js";
import { parseXml, type XmlElement } from "@poe-code/safe-fs/xml";
import type { DocBlock } from "./html.js";
import { odtPictureOpacity, odtImageGamma, gammaPicturePixels, grayscalePicturePixels, watermarkPicturePixels, monochromePicturePixels, bluePicturePixels, odtImageBlue, odtImagePath, odtImagePlacement, odtGraphicMargins, odtImageCrop, type OdtImageMargins } from "./odt-image.js";
import { readImageMetadata, decodePngImage, decodeJpegImage, encodePngImage } from "@poe-code/image-ast";

export function odtPdfBlocks(content: Uint8Array, resources: ReadonlyMap<string, Uint8Array>, inputPath?: string): DocBlock[] {
  const source = new TextDecoder().decode(content);
  // Preserve the older generated fragments that omit root namespace declarations.
  const root = parseXml(`<root xmlns:office="office" xmlns:text="text" xmlns:table="table" xmlns:draw="draw" xmlns:svg="svg" xmlns:xlink="xlink">${source.startsWith("<?xml") ? source.slice(source.indexOf("?>") + 2) : source}</root>`), blocks: DocBlock[] = [];
  const attribute = (element: XmlElement, name: string) => element.attributes.find(item => item.localName === name)?.value;
  const styles = new Map<string, XmlElement>();
  const namedStyles = new Set<XmlElement>();
  const faceScopes = new Map<XmlElement, Map<string, XmlElement>>();
  let word = false, presentation = false, bodyGlyphPaint = true;
  let bibliographyPrefix = "[", bibliographySuffix = "]", bibliographyNumbered = false;
  let firstParagraph: XmlElement | undefined, firstMaster: XmlElement | undefined;
  const collect = (element: XmlElement, faces = new Map<string, XmlElement>(), pageStoryStyles = false) => {
    if (element.localName === "text") word = true;
    if (element.localName === "bibliography-configuration") {
      bibliographyPrefix = attribute(element, "prefix") ?? "";
      bibliographySuffix = attribute(element, "suffix") ?? "";
      bibliographyNumbered = ["true", "1"].includes(attribute(element, "numbered-entries") ?? "false");
    }
    // Match retained ODT: authored frame directions outside lr-tb stay on
    // their existing path until writing modes are imported for layout.
    if (element.localName === "paragraph-properties" || element.localName === "page-layout-properties") {
      const mode = attribute(element, "writing-mode");
      if (mode !== undefined && mode !== "lr-tb") bodyGlyphPaint = false;
    }
    if (element.localName === "text-properties") {
      const rotation = attribute(element, "text-rotation-angle");
      if (rotation !== undefined && rotation !== "0" && rotation !== "90") bodyGlyphPaint = false;
    }
    if (word && (element.localName === "p" || element.localName === "h")) firstParagraph ??= element;
    if (element.localName === "master-page") firstMaster ??= element;
    if (element.localName === "master-page" || element.localName === "page-layout") styles.set(`${element.localName}:${attribute(element, "name") ?? ""}`, element);
    if (element.localName === "font-face") faces.set(attribute(element, "name") ?? "", element);
    if (element.localName === "text-properties") faceScopes.set(element, faces);
    if (element.localName === "styles") for (const child of element.children) if (child.localName === "style") namedStyles.add(child);
    if ((element.localName === "style" || element.localName === "default-style") && ["graphic", "paragraph", "text", "ruby"].includes(attribute(element, "family") ?? "") && !(pageStoryStyles && attribute(element, "family") === "graphic")) styles.set(`${attribute(element, "family")}:${attribute(element, "name") ?? ""}`, element);
    for (const child of element.children) collect(child, faces, pageStoryStyles || element.localName === "document-styles" && child.localName === "automatic-styles");
  };
  const commonStyles = resources.get("styles.xml");
  if (commonStyles) collect(parseXml(new TextDecoder().decode(commonStyles)));
  collect(root);
  let propLineSpacingShrinksFirstLine = true, addExternalLeading = true;
  const settings = resources.get("settings.xml");
  if (word && settings) {
    const configuration = parseXml(new TextDecoder().decode(settings)).children.find(element => element.localName === "settings");
    for (const set of configuration?.children ?? []) {
      if (set.localName !== "config-item-set" || attribute(set, "name") !== "ooo:configuration-settings") continue;
      // An imported configuration uses the legacy false default for omission.
      propLineSpacingShrinksFirstLine = false;
      addExternalLeading = false;
      // xmlimp.cxx enables this legacy override only when configuration exists.
      let forceZeroExternalLeading = true;
      for (const item of set.children) {
        if (item.localName !== "config-item" || attribute(item, "type") !== "boolean") continue;
        const name = attribute(item, "name");
        if (name === "AddExternalLeading") addExternalLeading = item.text.trim() !== "false" && item.text.trim() !== "0";
        else if (name === "UnxForceZeroExtLeading") forceZeroExternalLeading = item.text.trim() === "true" || item.text.trim() === "1";
        else if (name === "PropLineSpacingShrinksFirstLine") propLineSpacingShrinksFirstLine = item.text.trim() === "true" || item.text.trim() === "1";
      }
      // Both settings select the same physical metric without external leading.
      addExternalLeading &&= !forceZeroExternalLeading;
    }
  }
  const graphic = (name: string | undefined) => {
    const localStyle = name === undefined ? undefined : styles.get(`graphic:${name}`);
    const local = localStyle?.children.find(child => child.localName === "graphic-properties");
    // Writer applies local adjustments, not the named parent's values.
    const blue = word ? odtImageBlue(local && attribute(local, "blue")) : 0;
    const gamma = word ? odtImageGamma(local && attribute(local, "gamma")) : 1;
    let mirror: string | undefined, clip: string | undefined, colorMode: string | undefined, shadow: string | undefined;
    let frameBorders: import("./odp-cell-borders.js").OdpCellBorders = {};
    let framePadding: OdtImageMargins = {};
    let result: OdtImageMargins = {}, remaining = styles.size + 1;
    while (name !== undefined) {
      if (!remaining--) throw new Error("Cyclic ODT graphic style inheritance");
      const style = styles.get(`graphic:${name}`);
      if (!style) break;
      const properties = style.children.find(child => child.localName === "graphic-properties");
      shadow ??= properties && attribute(properties, "shadow");
      mirror ??= properties && attribute(properties, "mirror");
      clip ??= properties && attribute(properties, "clip");
      colorMode ??= properties && attribute(properties, "color-mode");
      result = {...odtGraphicMargins(new Map(properties?.attributes.map(item => [item.localName, item.value]))), ...result};
      if (word) frameBorders = {...odfBorders(new Map(properties?.attributes.map(item => [item.localName, item.value])), "picture"), ...frameBorders};
      if (word) framePadding = {...odtGraphicMargins(new Map(properties?.attributes.map(item => [item.localName, item.value])), "padding"), ...framePadding};
      name = attribute(style, "parent-style-name");
    }
    const defaults = styles.get("graphic:")?.children.find(child => child.localName === "graphic-properties");
    if (word) framePadding = {...odtGraphicMargins(new Map(defaults?.attributes.map(item => [item.localName, item.value])), "padding"), ...framePadding};
    return {
      blue, gamma,
      drawGlow: word && local ? odtPictureGlow(new Map(local.attributes.map(item => [item.localName, item.value])), localStyle && attribute(localStyle, "parent-style-name")) : undefined,
      drawShadow: word && local ? odtPictureDrawShadow(new Map(local.attributes.map(item => [item.localName, item.value])), localStyle && attribute(localStyle, "parent-style-name")) : undefined,
      clip: clip ?? (defaults && attribute(defaults, "clip")),
      colorMode: colorMode ?? (defaults && attribute(defaults, "color-mode")),
      frameShadow: word ? odtPictureShadow(shadow) : undefined,
      frameBorders: Object.keys(frameBorders).length ? frameBorders : undefined,
      framePadding: Object.values(framePadding).some(value => value !== 0) ? framePadding : undefined,
      imageMargins: {...odtGraphicMargins(new Map(defaults?.attributes.map(item => [item.localName, item.value]))), ...result},
      flipHorizontal: (mirror ?? (defaults && attribute(defaults, "mirror"))) === "horizontal"
    };
  };
  const paragraphProperties = (element: XmlElement): Pick<DocBlock, "spaceBefore" | "spaceAfter" | "lineSpacing" | "propLineSpacingShrinksFirstLine" | "addExternalLeading" | "defaultTabStop" | "tabStops" | "indent" | "alignment" | "textAlignment"> & {pageBreakBefore?: boolean} => {
    if (!word) return {};
    let name = attribute(element, "style-name") ?? "", remaining = styles.size + 1;
    const defaults = styles.get("paragraph:")?.children.find(child => child.localName === "paragraph-properties");
    let spacing: Pick<DocBlock, "spaceBefore" | "spaceAfter"> | undefined;
    let lineSpacing: DocBlock["lineSpacing"];
    let pageBreakBefore: boolean | undefined;
    const textAlignment = odtTextAlignment(element, styles);
    let alignment: "left" | "center" | "right" | "justify" | undefined;
    let defaultTabStop: number | undefined, tabStops: DocBlock["tabStops"], left: number | undefined, right: number | undefined, firstLine: number | undefined;
    while (true) {
      if (!remaining--) throw new Error("Invalid ODT paragraph style inheritance cycle");
      const style = styles.get(`paragraph:${name}`);
      const properties = style?.children.find(child => child.localName === "paragraph-properties");
      const before = properties && attribute(properties, "break-before"), after = properties && attribute(properties, "break-after");
      // Writer imports both attributes as one break type; an explicit auto
      // or break-after overrides an inherited break-before.
      if (before !== undefined || after !== undefined) pageBreakBefore ??= before === "page";
      const align = properties && attribute(properties, "text-align");
      if (alignment === undefined && (align === "left" || align === "center" || align === "right" || align === "justify")) alignment = align;
      const top = properties && attribute(properties, "margin-top"), bottom = properties && attribute(properties, "margin-bottom");
      if (!spacing && (top !== undefined || bottom !== undefined || !name)) {
        // Writer imports vertical margins as a pair. A missing half uses
        // document defaults, while styles with neither margin inherit both.
        const spaceBefore = odtLength(top ?? (defaults && attribute(defaults, "margin-top")) ?? "0pt");
        const spaceAfter = odtLength(bottom ?? (defaults && attribute(defaults, "margin-bottom")) ?? "0pt");
        if (spaceBefore < 0 || spaceBefore > 14400) throw new Error("Invalid ODT paragraph top margin");
        if (spaceAfter < 0 || spaceAfter > 14400) throw new Error("Invalid ODT paragraph bottom margin");
        spacing = {spaceBefore, spaceAfter};
      }
      const height = properties && attribute(properties, "line-height");
      if (lineSpacing === undefined && height !== undefined) {
        if (height.length > 64) throw new Error("Invalid ODT line height");
        const proportional = height === "normal" || height.endsWith("%");
        const number = height.endsWith("%") ? height.slice(0, -1).trim() : "";
        const percent = Number(number || NaN);
        // Preserve decimal import syntax below one percent and reject negatives.
        if (percent < 1 && [...number].some(character => !"-0123456789.".includes(character))
          || percent < 0) throw new Error("Invalid ODT line height");
        // Match retained ODT import: Writer's PROP percent uses 240ths in
        // shared layout; round up to preserve integer percentages like 101%.
        // XMLLineHeightHdl imports positive fractions as half-up whole percents.
        // Writer maps the rounded zero to normal before applying its positive floor.
        const roundedPercent = Math.round(percent);
        const line = height === "normal" || roundedPercent === 0 ? 240 : proportional
          ? Math.ceil(roundedPercent * 240 / 100)
          : Math.round(odtLength(height) * 20);
        if (!Number.isSafeInteger(line) || line <= 0 || line > 2147483647) throw new Error("Invalid ODT line height");
        // Writer CalcRealHeight (itrform2.cxx) floors positive proportional
        // leading at 50%; the imported setting controls the first-line ascent.
        lineSpacing = {line: proportional ? Math.max(120, line) : line, rule: proportional ? "auto" : "exact"};
      }
      const marginLeft = properties && attribute(properties, "margin-left");
      if (left === undefined && marginLeft !== undefined) left = odtLength(marginLeft);
      const marginRight = properties && attribute(properties, "margin-right");
      if (right === undefined && marginRight !== undefined) right = odtLength(marginRight);
      const textIndent = properties && attribute(properties, "text-indent");
      if (firstLine === undefined && textIndent !== undefined) firstLine = odtLength(textIndent);
      const distance = properties && attribute(properties, "tab-stop-distance");
      if (defaultTabStop === undefined && distance !== undefined) {
        // Writer imports the interval onto its integer-twip grid.
        defaultTabStop = Math.round(odtLength(distance) * 20) / 20;
        if (defaultTabStop <= 0) throw new Error("Invalid ODT tab distance");
      }
      const tabs = properties?.children.find(child => child.localName === "tab-stops");
      if (tabStops === undefined && tabs) {
        tabStops = [];
        for (const stop of tabs.children) if (stop.localName === "tab-stop") {
          if (tabStops.length >= 64) throw new Error("Unsupported ODT tab stops: more than 64 stops");
          const type = attribute(stop, "type"), leaderStyle = attribute(stop, "leader-style");
          const leaderText = attribute(stop, "leader-text")?.[0] ?? (leaderStyle === "dotted" ? "." : "");
          tabStops.push({position: odtLength(attribute(stop, "position")),
            alignment: type === "right" || type === "center" ? type : type === "char" ? "decimal" : "left",
            ...(leaderStyle && leaderStyle !== "none" && (leaderText === "." || leaderText === "_" || leaderText === "-" || leaderText === "·") ? {leader: leaderText === "." ? "dot" as const : leaderText === "_" ? "underscore" as const : leaderText === "-" ? "hyphen" as const : "middleDot" as const} : {})});
        }
      }
      if (!name) return {...spacing, pageBreakBefore: pageBreakBefore ?? false, lineSpacing, textAlignment, propLineSpacingShrinksFirstLine, addExternalLeading, alignment: alignment === "left" ? undefined : alignment === "justify" ? "both" : alignment, ...(left === undefined && right === undefined && firstLine === undefined ? {} : {indent: {left: left ?? 0, firstLine: firstLine ?? 0, right: right ?? 0}}), defaultTabStop: defaultTabStop ?? Math.round(144 / 2.54 * 20) / 20, tabStops};
      name = style && attribute(style, "parent-style-name") || "";
    }
  };
  const font = (element: XmlElement, family: "paragraph" | "text", inherited?: {sourceFontFamily: string | undefined; color: string | undefined; fontFamily: DocxFontFamily | undefined; bold: boolean | undefined; italic: boolean | undefined; emphasis: number | undefined; size: number | undefined; turkishCase: boolean | undefined; strikeWords: boolean | undefined; overline: boolean | "bold" | "double" | undefined; strike: boolean | "double" | "bold" | "/" | "X" | undefined; underline: number | undefined; underlineWords: boolean | undefined; underlineColor: string | undefined; emboss: boolean | undefined; imprint: boolean | undefined; shadow: boolean | undefined; combine: boolean | undefined; rotation: boolean | undefined; autoKerning: boolean | undefined; horizontalScale: number | undefined; characterSpacing: number | undefined; outline: boolean | undefined; smallCaps: boolean | undefined; textTransform: OdtTextTransform | undefined}) => {
    const properties = (style: XmlElement | undefined): NonNullable<typeof inherited> & {sizePercent: number | undefined; sizeDelta: number | undefined} => {
      const text = style?.children.find(child => child.localName === "text-properties");
      const reference = text && attribute(text, "font-name");
      const face = reference ? faceScopes.get(text!)?.get(reference) : undefined;
      const selection = word ? face ?? text : undefined;
      let sourceFontFamily = selection && attribute(selection, "font-family");
      const family = selection && odtFontFamily(sourceFontFamily, attribute(selection, "font-family-generic"), attribute(selection, "font-pitch"));
      sourceFontFamily = sourceFontFamily?.split(",")[0]?.trim();
      if (sourceFontFamily && (sourceFontFamily[0] === "'" || sourceFontFamily[0] === '"') && sourceFontFamily.at(-1) === sourceFontFamily[0]) sourceFontFamily = sourceFontFamily.slice(1, -1);
      const weight = text && attribute(text, "font-weight");
      const posture = word && text ? attribute(text, "font-style") : undefined;
      const color = word && text ? attribute(text, "color") : undefined;
      const fontSize = text && attribute(text, "font-size");
      const relative = text && attribute(text, "font-size-rel");
      const sizeDelta = relative === undefined ? undefined : odtLength(relative);
      let size: number | undefined, sizePercent: number | undefined;
      if (fontSize) {
        const percent = fontSize.endsWith("%");
        const number = fontSize.slice(0, percent ? -1 : -2);
        const units: Record<string, number> = {pt: 1, in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pc: 12};
        const value = Number(number) * (percent ? 1 : units[fontSize.slice(-2)] ?? NaN);
        if (number && [...number].every(c => c === "." || c >= "0" && c <= "9") && Number.isFinite(value) && value > 0) {
          if (percent) sizePercent = value;
          else size = value;
        }
      }
      const raw = text && attribute(text, "text-scale");
      const value = raw?.endsWith("%") ? Number(raw.slice(0, -1)) : NaN;
      const spacing = text && attribute(text, "letter-spacing");
      let characterSpacing: number | undefined;
      if (spacing !== undefined) {
        characterSpacing = spacing === "normal" ? 0 : Math.round(odtLength(spacing) * 20);
        if (!Number.isSafeInteger(characterSpacing) || characterSpacing < -2147483648 || characterSpacing > 2147483647) throw new Error("Invalid ODT character spacing");
      }
      const language = text && attribute(text, "language");
      const transform = text && attribute(text, "text-transform");
      const variant = text && attribute(text, "font-variant");
      const emphasize = text && attribute(text, "text-emphasize");
      const combine = text && attribute(text, "text-combine");
      const rotation = text && attribute(text, "text-rotation-angle");
      const kerning = text && attribute(text, "letter-kerning");
      const shadow = text && attribute(text, "text-shadow");
      const outline = text && attribute(text, "text-outline");
      const overlineStyle = text && attribute(text, "text-overline-style");
      const overlineType = text && attribute(text, "text-overline-type");
      const overlineWidth = text && attribute(text, "text-overline-width");
      const underlineMode = text && attribute(text, "text-underline-mode");
      const underlineStyle = text && attribute(text, "text-underline-style");
      const underlineType = text && attribute(text, "text-underline-type");
      const underlineWidth = text && attribute(text, "text-underline-width");
      const underlineColor = text && attribute(text, "text-underline-color");
      const resolvedUnderlineColor = underlineColor === "font-color" ? underlineColor : underlineColor?.length === 7 && underlineColor[0] === "#" && Array.from(underlineColor.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)) ? underlineColor.slice(1).toLowerCase() : undefined;
      const strikeStyle = text && attribute(text, "text-line-through-style");
      const strikeType = text && attribute(text, "text-line-through-type");
      const strikeMode = text && attribute(text, "text-line-through-mode");
      const strikeWidth = text && attribute(text, "text-line-through-width");
      const strikeText = text && attribute(text, "text-line-through-text");
      const relief = text && attribute(text, "font-relief");
      const hasRelief = relief === "embossed" || relief === "engraved" || relief === "none";
      return {sourceFontFamily: family === undefined ? undefined : sourceFontFamily ?? "", fontFamily: family === "Helvetica" ? "Arial" : family, bold: weight === "bold" ? true : weight === "normal" ? false : undefined, emphasis: emphasize === "dot" || emphasize === "dot above" || emphasize === "above dot" ? 1 : emphasize === "circle above" ? 2 : emphasize === "accent above" ? 3 : emphasize === "dot below" ? 4 : emphasize === "circle below" ? 6 : emphasize === "disc above" ? 7 : emphasize === "disc below" ? 8 : emphasize === "accent below" ? 9 : emphasize === "none" ? 0 : undefined, size, sizePercent, sizeDelta, strikeWords: strikeMode === "skip-white-space" ? true : strikeMode === "continuous" ? false : undefined, turkishCase: language === undefined ? undefined : language.toLowerCase() === "tr", characterSpacing, strike: word && (strikeText === "/" || strikeText === "X") ? strikeText : word && strikeStyle === "solid" && strikeType === "none" && strikeWidth === "auto" ? true
        : word && strikeStyle === "none" && (strikeType === "single" || strikeType === "double") && strikeWidth === "auto" ? strikeType === "double" ? "double" : true
        : word && strikeStyle === "none" && strikeType === "none" && strikeWidth === "bold" ? "bold"
        : strikeStyle === "none" || strikeType === "none" ? false : (strikeStyle === "solid" || word && strikeStyle === "dot-dash" || word && strikeStyle === "dot-dot-dash" || word && strikeStyle === "wave" || strikeStyle === "long-dash" || word && strikeStyle === "dash" || word && strikeStyle === "dotted" || strikeStyle === undefined && (strikeType === "single" || strikeType === "double")) ? strikeType === "double" ? "double" : strikeWidth === "bold" ? "bold" : true
        : strikeStyle === undefined && strikeType === undefined ? strikeWidth === "bold" ? "bold" : strikeWidth === "auto" ? false : undefined : undefined,
        color: color?.length === 7 && color[0] === "#" && Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char)) ? color.slice(1).toLowerCase() : undefined,
        italic: posture === "italic" || posture === "oblique" ? true : posture === "normal" ? false : undefined,
        overline: word && overlineStyle === "solid" && overlineType === "none" && overlineWidth === "auto" ? true : overlineStyle === "none" && (overlineType === "single" || overlineType === "double") && overlineWidth === "auto" ? (overlineType === "double" ? "double" : true) : word && overlineStyle === "none" && overlineType === "none" && overlineWidth === "bold" ? "bold" : overlineStyle === "none" || overlineType === "none" ? false : word && overlineStyle === "solid" && (overlineType === undefined || overlineType === "single") && (overlineWidth === "bold" || overlineType === "single" && overlineWidth === "thick") ? "bold" : overlineStyle === "solid" && (overlineType === undefined || overlineType === "single" || overlineType === "double") && (overlineWidth === undefined || overlineWidth === "auto" || word && overlineType === "single" && (overlineWidth === "thin" || overlineWidth === "medium")) ? (overlineType === "double" ? "double" : true) : undefined,
        underline: word && underlineStyle === "solid" && underlineType === "none" && underlineWidth === "auto" ? 1
        : word && underlineStyle === "none" && (underlineType === "single" || underlineType === "double") && (underlineWidth === undefined || underlineWidth === "auto") ? underlineType === "double" ? 2 : 1
        : word && underlineStyle === "none" && underlineType === "none" && underlineWidth === "bold" ? 10
        : underlineStyle === "none" || underlineType === "none" ? 0 : (underlineStyle === "solid" || underlineStyle === undefined && (underlineType === "single" || underlineType === "double")) ? underlineType === "double" ? 2 : underlineWidth === "bold" || word && underlineStyle === "solid" && underlineType === "single" && underlineWidth === "thick" ? 10 : 1
        : underlineStyle === "wave" ? word && underlineType === "double" ? 17 : word && underlineWidth === "bold" ? 16 : 4 : underlineStyle === "dotted" ? word && underlineWidth === "bold" ? 12 : 5 : underlineStyle === "dash" ? word && underlineWidth === "bold" ? 11 : 6 : word && underlineStyle === "dot-dash" ? underlineWidth === "bold" ? 15 : 7 : word && underlineStyle === "dot-dot-dash" ? underlineWidth === "bold" ? 14 : 8 : word && underlineStyle === "long-dash" ? underlineWidth === "bold" ? 9 : 13
        : underlineStyle === undefined && underlineType === undefined ? underlineWidth === "bold" ? 10 : underlineWidth === "auto" || underlineWidth === undefined && word && resolvedUnderlineColor !== undefined ? 0 : undefined : undefined,
        underlineWords: underlineMode === "skip-white-space" ? true : underlineMode === "continuous" ? false : undefined,
        underlineColor: resolvedUnderlineColor,
        emboss: hasRelief ? relief === "embossed" : undefined, imprint: hasRelief ? relief === "engraved" : undefined, shadow: shadow ? shadow !== "none" : undefined, combine: combine === "lines" ? true : combine === "none" ? false : undefined, horizontalScale: Number.isInteger(value) && value > 0 && value <= 32767 ? value : undefined,
        autoKerning: kerning === "true" ? true : kerning === "false" ? false : undefined,
        rotation: rotation === "90" ? true : rotation === "0" ? false : undefined,
        outline: outline === "true" ? true : outline === "false" ? false : undefined,
        textTransform: transform === "uppercase" || transform === "lowercase" || transform === "capitalize" || transform === "none" ? transform : undefined,
        smallCaps: variant === "small-caps" ? true : variant === "normal" ? false : undefined};
    };
    let name = attribute(element, "style-name"), remaining = styles.size + 1;
    let size: number | undefined, sizeScale = 1, sizeDelta = 0;
    let strikeWords: boolean | undefined, overline: boolean | "bold" | "double" | undefined;
    let strike: boolean | "double" | "bold" | "/" | "X" | undefined, underlineColor: string | undefined;
    let sourceFontFamily: string | undefined, fontFamily: DocxFontFamily | undefined, color: string | undefined;
    let bold: boolean | undefined, italic: boolean | undefined;
    let emphasis: number | undefined;
    let underlineWords: boolean | undefined;
    let turkishCase: boolean | undefined, underline: number | undefined, emboss: boolean | undefined, imprint: boolean | undefined, shadow: boolean | undefined, combine: boolean | undefined, rotation: boolean | undefined, autoKerning: boolean | undefined, horizontalScale: number | undefined, characterSpacing: number | undefined, outline: boolean | undefined, smallCaps: boolean | undefined, textTransform: OdtTextTransform | undefined;
    while (name !== undefined) {
      if (!remaining--) throw new Error("Invalid ODT font style inheritance cycle");
      const style = styles.get(`${family}:${name}`);
      if (!style) break;
      const resolved = properties(style);
      sourceFontFamily ??= resolved.sourceFontFamily;
      fontFamily ??= resolved.fontFamily;
      bold ??= resolved.bold;
      italic ??= resolved.italic;
      color ??= resolved.color;
      emphasis ??= resolved.emphasis;
      if (size === undefined) {
        if (resolved.size !== undefined) size = resolved.size * sizeScale + sizeDelta;
        else if (family === "paragraph" && namedStyles.has(style)) {
          if (resolved.sizeDelta !== undefined) sizeDelta += resolved.sizeDelta * sizeScale;
          else if (resolved.sizePercent !== undefined) sizeScale *= resolved.sizePercent / 100;
        }
        if (!Number.isFinite(sizeDelta) || !Number.isFinite(size ?? sizeScale) || (size ?? sizeScale) <= 0) throw new Error("Invalid ODT font size");
      }
      overline ??= resolved.overline; strikeWords ??= resolved.strikeWords; turkishCase ??= resolved.turkishCase; strike ??= resolved.strike; underline ??= resolved.underline; underlineWords ??= resolved.underlineWords; underlineColor ??= resolved.underlineColor; emboss ??= resolved.emboss; imprint ??= resolved.imprint; shadow ??= resolved.shadow; combine ??= resolved.combine; rotation ??= resolved.rotation; autoKerning ??= resolved.autoKerning; horizontalScale ??= resolved.horizontalScale; characterSpacing ??= resolved.characterSpacing; outline ??= resolved.outline; smallCaps ??= resolved.smallCaps; textTransform ??= resolved.textTransform;
      name = attribute(style, "parent-style-name");
    }
    const defaults = family === "paragraph" ? properties(styles.get("paragraph:")) : undefined;
    const baseSize = inherited?.size ?? defaults?.size;
    size ??= baseSize === undefined && sizeScale === 1 && sizeDelta === 0 ? undefined : (baseSize ?? 11) * sizeScale + sizeDelta;
    if (size !== undefined && (!Number.isFinite(size) || size <= 0)) throw new Error("Invalid ODT font size");
    return {sourceFontFamily: sourceFontFamily ?? inherited?.sourceFontFamily ?? defaults?.sourceFontFamily, color: color ?? inherited?.color ?? defaults?.color, fontFamily: fontFamily ?? inherited?.fontFamily ?? defaults?.fontFamily, bold: bold ?? inherited?.bold ?? defaults?.bold, italic: italic ?? inherited?.italic ?? defaults?.italic, emphasis: emphasis ?? inherited?.emphasis ?? defaults?.emphasis, size, overline: overline ?? inherited?.overline ?? defaults?.overline, strikeWords: strikeWords ?? inherited?.strikeWords ?? defaults?.strikeWords, turkishCase: turkishCase ?? inherited?.turkishCase ?? defaults?.turkishCase, strike: strike ?? inherited?.strike ?? defaults?.strike, underline: underline ?? inherited?.underline ?? defaults?.underline, underlineWords: underlineWords ?? inherited?.underlineWords ?? defaults?.underlineWords, underlineColor: underlineColor ?? inherited?.underlineColor ?? defaults?.underlineColor, emboss: emboss ?? inherited?.emboss ?? defaults?.emboss, imprint: imprint ?? inherited?.imprint ?? defaults?.imprint,
      shadow: shadow ?? inherited?.shadow ?? defaults?.shadow, combine: combine ?? inherited?.combine ?? defaults?.combine, horizontalScale: horizontalScale ?? inherited?.horizontalScale ?? defaults?.horizontalScale,
      autoKerning: autoKerning ?? inherited?.autoKerning ?? defaults?.autoKerning,
      rotation: rotation ?? inherited?.rotation ?? defaults?.rotation,
      characterSpacing: characterSpacing ?? inherited?.characterSpacing ?? defaults?.characterSpacing,
      outline: outline ?? inherited?.outline ?? defaults?.outline,
      textTransform: textTransform ?? inherited?.textTransform ?? defaults?.textTransform,
      smallCaps: smallCaps ?? inherited?.smallCaps ?? defaults?.smallCaps};
  };
  const frame = (element: XmlElement): DocBlock | undefined => {
    const image = element.children.find(child => child.localName === "image");
    if (!image) return;
    let imageBytes = resources.get(odtImagePath(attribute(image, "href")));
    if (!imageBytes?.length) throw new Error("Missing referenced ODT image");
    const {clip, colorMode, blue, gamma, ...properties} = graphic(attribute(element, "style-name"));
    const crop = clip === undefined ? undefined : odtImageCrop(clip, readImageMetadata(imageBytes));
    const localName = attribute(element, "style-name");
    const local = word && localName !== undefined ? styles.get(`graphic:${localName}`)?.children.find(child => child.localName === "graphic-properties") : undefined;
    const colorInversion = local && ["true", "1"].includes(attribute(local, "color-inversion")?.trim() ?? "");
    const imageOpacity = odtPictureOpacity(local && attribute(local, "image-opacity"));
    const softEdgeRadius = local ? odtSoftEdgeRadius(attribute(local, "softedge-radius")) : undefined;
    const placement = odtImagePlacement(attribute(element, "width"), attribute(element, "height"), presentation ? "page" : attribute(element, "anchor-type"), attribute(element, "x"), attribute(element, "y"), word ? attribute(element, "anchor-page-number") : undefined);
    const tone = local ? odtPictureTone(attribute(local, "luminance"), attribute(local, "contrast"), attribute(local, "green"), attribute(local, "red")) : undefined;
    if (softEdgeRadius || colorInversion || tone || gamma !== 1 || blue || colorMode === "greyscale" || colorMode === "watermark" || colorMode?.trim() === "mono") {
      let decoded = imageBytes[0] === 137 ? decodePngImage(imageBytes) : decodeJpegImage(imageBytes);
      if (tone) applyPictureTone(decoded.data, tone);
      if (colorMode === "watermark") watermarkPicturePixels(decoded.data);
      else if (colorMode === "greyscale") grayscalePicturePixels(decoded.data);
      else if (colorMode?.trim() === "mono") monochromePicturePixels(decoded.data);
      if (blue) bluePicturePixels(decoded.data, blue);
      if (gamma !== 1) gammaPicturePixels(decoded.data, gamma);
      if (colorInversion) invertPicturePixels(decoded.data);
      if (softEdgeRadius) decoded = softEdgePicture(decoded, placement, softEdgeRadius);
      imageBytes = encodePngImage(decoded);
    }
    const transform = attribute(element, "transform");
    // Draw text-box padding does not inset the bitmap in a transformed picture.
    if (transform) properties.framePadding = undefined;
    const rotation = word ? odtImageRotation(placement, properties.imageMargins, transform) : 0;
    return {kind: "image", imageOpacity, imageBytes, ...(crop ? {crop} : {}), ...properties, ...placement, rotation};
  };
  const stylesByName = styles;
  const visit = (element: XmlElement, inBody = false) => {
    let body = element.localName === "text" || inBody && !["frame", "note", "annotation"].includes(element.localName);
    if (element.localName === "presentation") {
      presentation = true;
      let slides = 0;
      for (const page of element.children) {
        if (page.localName !== "page" || attribute(page, "visibility") === "hidden") continue;
        // Break at the preceding slide's size before selecting this slide's master.
        if (slides++) blocks.push({kind: "pageBreak", pageSize: blocks.at(-1)!.pageSize!});
        const selected = attribute(page, "master-page-name");
        const master = selected ? styles.get(`master-page:${selected}`) : firstMaster;
        const layoutName = master && attribute(master, "page-layout-name");
        const properties = layoutName ? styles.get(`page-layout:${layoutName}`)?.children.find(child => child.localName === "page-layout-properties") : undefined;
        const pageSize = {width: 612, height: 792};
        for (const dimension of ["width", "height"] as const) {
          const value = properties && attribute(properties, `page-${dimension}`);
          if (value === undefined) continue;
          const points = odtLength(value);
          if (points <= 0 || points > 14400) throw new Error("Invalid ODT page dimension");
          pageSize[dimension] = points;
        }
        const first = blocks.length;
        for (const child of page.children) visit(child);
        if (blocks.length === first) blocks.push({kind: "paragraph", text: ""});
        for (let index = first; index < blocks.length; index++) blocks[index]!.pageSize = pageSize;
      }
      presentation = false;
      if (!blocks.length) blocks.push({kind: "paragraph", text: ""});
      return;
    }
    if (element.localName === "notes") return;
    if (element.localName === "frame" && element.children.some(child => child.localName === "image")) { blocks.push(frame(element)!); return; }
    if (element.localName === "p" || element.localName === "h") {
      const {pageBreakBefore, defaultTabStop, tabStops, ...spacing} = paragraphProperties(element);
      if (body && pageBreakBefore) blocks.push({kind: "pageBreakBefore"});
      const firstBlock = blocks.length, heading = element.localName === "h", format = font(element, "paragraph");
      let ruby: DocxRuby | undefined;
      let uri: string | undefined;
      let wordStart = true, explicitTabs = false, ignoreLeadingSpace = true;
      let text = "", styles: NonNullable<DocBlock["styles"]> = [];
      let portionBoundaries: number[] = [];
      let bookmarks: NonNullable<DocBlock["bookmarks"]> = [];
      let comments: NonNullable<DocBlock["comments"]> = [];
      type NamedHint = {style: XmlElement; parent: NamedHint | undefined};
      let namedHint: NamedHint | undefined, paintedHint: NamedHint | undefined;
      const hasText = (element: XmlElement): boolean => element.localName !== "frame" && (word && element.localName === "s" || element.content.some(part => part.kind === "element" ? hasText(part) : (part.kind === "text" || part.kind === "cdata") && !!part.text.trim()));
      const mixed = hasText(element);
      const flush = (empty = false) => {
        const preserved = styles.filter(style => style.preserveSpace || style.hardBreak);
        const trim = Math.min(text.length - text.trimStart().length, preserved[0]?.start ?? text.length);
        let end = Math.max(text.trimEnd().length, preserved.at(-1)?.end ?? 0);
        // Writer keeps the first ordinary terminal space, after leading/raw
        // whitespace normalization. Counted spans retain their own exact range.
        if (word && body && end > trim && text[end] === " ") {
          const terminal = styles.find(style => style.start <= end && style.end > end);
          styles = styles.filter(style => style.start < end).map(style => ({...style, end: Math.min(end, style.end)}));
          styles.push({...terminal, bold: terminal?.bold ?? heading, italic: terminal?.italic ?? false, start: end, end: end + 1, preserveSpace: true});
          end++;
        }
        if (end > trim || empty) blocks.push({kind: heading ? "heading" : "paragraph", text: text.slice(trim, end), ...(comments.length ? {comments: comments.map(comment => ({...comment, offset: Math.max(trim, Math.min(end, comment.offset)) - trim}))} : {}), ...(bookmarks.length ? {bookmarks: bookmarks.map(mark => ({...mark, offset: Math.max(trim, Math.min(end, mark.offset)) - trim}))} : {}), ...(portionBoundaries.length ? {portionBoundaries: portionBoundaries.filter(at => at > trim && at < end).map(at => at - trim)} : {}), ...spacing, ...(explicitTabs ? {defaultTabStop, tabStops} : {}), ...(empty && end <= trim || styles.some(style => style.hardBreak) ? {paragraphFont: {size: format.size, fontFamily: format.fontFamily, bold: format.bold ?? heading, italic: format.italic ?? false}} : {}), ...(word && bodyGlyphPaint && body ? {bodyGlyphOriginOffset: 0.1} : {}), styles: styles.filter(style => style.end > trim && style.start < end).map(style => ({...style, start: Math.max(trim, style.start) - trim, end: Math.min(end, style.end) - trim}))});
        text = ""; styles = []; portionBoundaries = []; bookmarks = []; comments = []; paintedHint = undefined; explicitTabs = false; ignoreLeadingSpace = true;
      };
      const append = (source: string, format: ReturnType<typeof font>, preserveSpace = false) => {
        if (word) {
          if (preserveSpace) ignoreLeadingSpace = false;
          else {
            // Writer shares ordinary XML whitespace state across nested spans.
            // Resolve effective text before assigning font ranges so discarded
            // whitespace cannot contribute a font box to line measurement.
            let normalized = "";
            for (const char of source) {
              if (char === " " || char === "\t" || char === "\n" || char === "\r") {
                if (!ignoreLeadingSpace) normalized += " ";
                ignoreLeadingSpace = true;
              } else { normalized += char; ignoreLeadingSpace = false; }
            }
            source = normalized;
          }
          if (!source.length) return;
        }
        if (word && body && source.length) {
          let current = namedHint, previous = paintedHint;
          while (current !== previous) {
            if (!current || !previous || current.style !== previous.style) {
              if (portionBoundaries.at(-1) !== text.length) portionBoundaries.push(text.length);
              break;
            }
            current = current.parent; previous = previous.parent;
          }
          paintedHint = namedHint;
        }
        const {bold, italic, strike, turkishCase, underlineWords, ...font} = format;
        const capitalized = format.textTransform === "capitalize" ? odtCapitalize(source, wordStart, turkishCase) : undefined;
        const value = capitalized?.text ?? (format.textTransform === "uppercase" ? docxDisplayUppercase(source, turkishCase) : format.textTransform === "lowercase" ? odtLowercase(source, turkishCase) : source);
        if (source.length) wordStart = capitalized?.wordStart ?? (source.endsWith(" ") || source.endsWith("\t"));
        if (uri || ruby || preserveSpace || format.color !== undefined || format.fontFamily !== undefined || bold !== undefined || italic !== undefined || format.overline !== undefined || format.emphasis !== undefined || format.size !== undefined || format.strikeWords !== undefined || strike !== undefined || format.underline !== undefined || format.underlineColor !== undefined || format.emboss !== undefined || format.imprint !== undefined || format.shadow !== undefined || format.combine !== undefined || format.rotation !== undefined || format.autoKerning !== undefined || format.horizontalScale !== undefined || format.characterSpacing !== undefined || format.outline !== undefined || format.smallCaps || format.textTransform === "uppercase" || format.textTransform === "lowercase" || format.textTransform === "capitalize") styles.push({ruby, uri, ...(preserveSpace ? {preserveSpace} : {}), start: text.length, end: text.length + value.length, bold: bold ?? heading, italic: italic ?? false, ...font, underline: underlineWords && font.underline === 1 ? 3 : font.underline, underlineColor: font.underlineColor === "font-color" ? undefined : font.underlineColor, turkishCase, ...(strike === undefined ? {} : {strike}), smallCaps: format.smallCaps && (format.textTransform === undefined || format.textTransform === "none")});
        text += value;
      };
      const inline = (element: XmlElement, format: ReturnType<typeof font>) => {
        if (element.localName === "annotation" && element.namespace === "urn:oasis:names:tc:opendocument:xmlns:office:1.0") {
          const content = (node: XmlElement): string => {
            if (node.localName === "tab") return "\t";
            if (node.localName === "line-break") return "\n";
            if (node.localName === "s") {
              const count = Number(attribute(node, "c") ?? 1);
              if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
              return " ".repeat(Math.min(count, 0xffff));
            }
            return node.content.map(part => part.kind === "element" ? content(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
          };
          const author = element.children.find(child => child.localName === "creator")?.text ?? "";
          const date = element.children.find(child => child.localName === "date")?.text ?? "";
          const parsed = new Date(date.endsWith("Z") || date.slice(10).includes("+") || date.slice(10).includes("-") ? date : date + "Z");
          const stamp = Number.isFinite(parsed.getTime()) ? `D:${parsed.toISOString().slice(0, 19).replaceAll("-", "").replaceAll(":", "").replace("T", "")}Z` : date;
          comments.push({offset: text.length, contents: element.children.filter(child => child.localName === "p").map(content).join("\n"), author, date: stamp});
          return;
        }
        if (element.localName === "annotation-end" && element.namespace === "urn:oasis:names:tc:opendocument:xmlns:office:1.0") return;
        if (word && body && (element.localName === "bookmark" || element.localName === "bookmark-start")
          && (element.namespace === "text" || element.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0")) {
          const name = attribute(element, "name");
          if (name) bookmarks.push({name, offset: text.length, start: true});
          return;
        }
        if (word && element.localName === "ruby") {
          if (ruby) throw new Error("Unsupported nested ODT ruby");
          let name = attribute(element, "style-name"), alignment: string | undefined, position: string | undefined;
          let remaining = stylesByName.size + 1;
          while (name !== undefined) {
            if (!remaining--) throw new Error("Invalid ODT ruby style inheritance cycle");
            const style = stylesByName.get(`ruby:${name}`);
            if (!style) break;
            const properties = style.children.find(child => child.localName === "ruby-properties");
            alignment ??= properties && attribute(properties, "ruby-align");
            position ??= properties && attribute(properties, "ruby-position");
            name = attribute(style, "parent-style-name");
          }
          if (position && position !== "above") throw new Error(`Unsupported ODT ruby position: ${position}`);
          const align = docxRubyAlignment(alignment === "distribute-space" ? "distributeSpace" : alignment === "distribute-letter" ? "distributeLetter" : alignment);
          const base = element.children.find(child => child.localName === "ruby-base");
          const annotation = element.children.find(child => child.localName === "ruby-text");
          if (!base || !annotation) throw new Error("Invalid ODT ruby ranges");
          const id = text.length;
          ruby = {id, annotation: true, alignment: align};
          inline(annotation, font(annotation, "text", {...format, size: (format.size ?? 11) / 2}));
          ruby = {id, annotation: false, alignment: align};
          inline(base, format);
          ruby = undefined;
          return;
        }
        if (word && !bibliographyNumbered && element.localName === "bibliography-mark") {
          const identifier = attribute(element, "identifier") ?? "";
          // Imported DOCX CITATION marks keep their cached title display.
          if (!identifier.trimStart().startsWith("CITATION")) {
            append(bibliographyPrefix + identifier + bibliographySuffix, format);
            return;
          }
        }
        if (word && element.localName === "tab") {
          append("\t", format, true);
          explicitTabs = true;
          return;
        }
        if (word && element.localName === "line-break") {
          styles.push({size: format.size, fontFamily: format.fontFamily, start: text.length, end: text.length + 1,
            bold: format.bold ?? heading, italic: format.italic ?? false, hardBreak: true});
          text += "\n";
          ignoreLeadingSpace = false;
          wordStart = true;
          return;
        }
        if (word && element.localName === "s") {
          const count = Number(attribute(element, "c") ?? 1);
          if (!Number.isSafeInteger(count) || count < 1) throw new Error("Invalid ODT space count");
          // Writer's XMLCharContext clamps each positive count to SAL_MAX_UINT16.
          append(" ".repeat(Math.min(count, 0xffff)), format, true);
          return;
        }
        // This parser flattens inline notes/annotations; keep such portions on
        // their existing paint path rather than shifting non-body glyphs.
        if (element.localName === "note" || element.localName === "annotation") body = false;
        for (const part of element.content) {
          if (part.kind === "element") {
            if (part.localName === "frame") {
              const image = frame(part);
              if (image && mixed && attribute(part, "anchor-type") === "as-char") {
                styles.push({start: text.length, end: text.length + 1, bold: false, italic: false,
                  image: {bytes: image.imageBytes!, frameShadow: image.frameShadow, drawShadow: image.drawShadow, drawGlow: image.drawGlow, framePadding: image.framePadding, frameBorders: image.frameBorders, opacity: image.imageOpacity, width: image.width!, height: image.height!, ...(image.rotation ? {rotation: image.rotation, margins: image.imageMargins} : {}), crop: image.crop, flipHorizontal: image.flipHorizontal}});
                text += "\ufffc";
                ignoreLeadingSpace = false;
              } else { flush(); if (image) blocks.push(image); }
            }
            else {
              const start = text.length;
              const resolved = part.localName === "span" ? font(part, "text", format) : format;
              const spanStyle = part.localName === "span" ? stylesByName.get(`text:${attribute(part, "style-name")}`) : undefined;
              const parentHint = namedHint, parentUri = uri;
              if (word && part.localName === "a" && (part.namespace === "text" || part.namespace === "urn:oasis:names:tc:opendocument:xmlns:text:1.0")) {
                const target = attribute(part, "href");
                // ODT external references use the package's content.xml base.
                uri = target?.startsWith("#") ? body ? target : undefined
                  : target && inputPath ? resolveDocxLinkSync(target, `${inputPath}/content.xml`) : undefined;
              }
              if (word && body && spanStyle && namedStyles.has(spanStyle)) namedHint = {style: spanStyle, parent: parentHint};
              inline(part, resolved);
              namedHint = parentHint;
              uri = parentUri;
              // Empty styled spans retain their existing hint boundary too.
              if (word && body && spanStyle && text.length === start
                && portionBoundaries.at(-1) !== text.length) portionBoundaries.push(text.length);
            }
          } else if (part.kind === "text" || part.kind === "cdata") {
            append(part.text, format);
          }
        }
      };
      // Only a whole paragraph owns an empty line, not fragments around frames.
      inline(element, format); flush(word && body && blocks.length === firstBlock);
      if (word && body && heading) {
        const authored = Number(attribute(element, "outline-level"));
        const level = Number.isInteger(authored) && authored >= 1 ? Math.min(authored, 9) : 1;
        const paragraphs = blocks.slice(firstBlock).filter(block => block.kind === "heading");
        const first = paragraphs.find(block => block.text?.trim());
        if (first) first.outline = {level, title: paragraphs.map(block => block.text ?? "").join(" ").trim()};
      }
      for (let at = firstBlock; at + 1 < blocks.length; at++) {
        if (blocks[at]!.kind === "image" && !blocks[at]!.pagePosition && blocks[at + 1]!.kind === "image" && !blocks[at + 1]!.pagePosition) blocks[at]!.imageContinues = true;
      }
      return;
    }
    if (element.localName === "table") {
      const rows: string[][] = [];
      const text = (element: XmlElement): string => element.content.map(part => part.kind === "element" ? text(part) : part.kind === "text" || part.kind === "cdata" ? part.text : "").join("");
      const row = (element: XmlElement) => {
        if (element.localName === "table-row") {
          const cells = element.children.filter(child => child.localName === "table-cell").map(cell => text(cell).trim());
          if (cells.length) rows.push(cells);
        } else for (const child of element.children) row(child);
      };
      row(element);
      if (rows.length) blocks.push({kind: "table", rows});
      return;
    }
    for (const child of element.children) visit(child, body);
  };
  visit(root);
  if (!blocks.length) blocks.push({kind: "paragraph", text: root.text.trim()});
  if (word) {
    let name = firstParagraph && attribute(firstParagraph, "style-name"), selected: string | undefined, remaining = styles.size + 1;
    while (name !== undefined) {
      if (!remaining--) throw new Error("Invalid ODT paragraph style inheritance cycle");
      const style = styles.get(`paragraph:${name}`);
      if (!style) break;
      selected = attribute(style, "master-page-name");
      if (selected) break;
      name = attribute(style, "parent-style-name");
    }
    const master = selected ? styles.get(`master-page:${selected}`) : firstMaster;
    const layoutName = master && attribute(master, "page-layout-name");
    const properties = layoutName ? styles.get(`page-layout:${layoutName}`)?.children.find(child => child.localName === "page-layout-properties") : undefined;
    if (properties) {
      const pageSize: NonNullable<DocBlock["pageSize"]> = {width: 612, height: 792};
      for (const dimension of ["width", "height"] as const) {
        const value = attribute(properties, `page-${dimension}`);
        if (value === undefined) continue;
        const points = odtLength(value);
        if (points <= 0 || points > 14400) throw new Error("Invalid ODT page dimension");
        // Writer imports page dimensions as integer hundredths of a millimetre.
        pageSize[dimension] = Math.round(points * 2540 / 72) * 72 / 2540;
      }
      const all = attribute(properties, "margin");
      for (const side of ["top", "bottom", "left", "right"] as const) {
        const value = attribute(properties, `margin-${side}`) ?? all;
        if (value === undefined) continue;
        const points = odtLength(value);
        if (points < 0 || points > 14400) throw new Error("Invalid ODT page margin");
        pageSize.margins ??= {top: 72, bottom: 54, left: 54, right: 54, header: 0, footer: 0};
        // XML_TYPE_MEASURE imports MM100 before Writer stores page margins in twips.
        pageSize.margins[side] = Math.round(Math.round(points * 2540 / 72) * 1440 / 2540) / 20;
      }
      for (const block of blocks) block.pageSize = pageSize;
    }
  }
  return blocks;
}
