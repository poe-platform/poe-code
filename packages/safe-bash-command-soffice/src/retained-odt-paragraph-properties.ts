import { docxTextAlignments } from "./docx-text-alignment.js";
import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { RetainedParagraphBox } from "./retained-blocks.js";
import { odfBorders } from "./odp-cell-borders.js";
import { odtLength } from "./odt-length.js";
import { retainXmlText } from "./retained-xml-text.js";
import { retainOdfPageLayouts } from "./retained-odf-page-layout.js";

/** Resolve paragraph alignment, indentation and breaks with style names and cached results in caller storage. */
export async function retainOdtParagraphProperties(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal, noteDefaults?: (name: {position: number; size: number}) => Promise<boolean>) {
  const named = new SpanMap(storage, signal), alignments = new IntegerTable(storage), breaks = new IntegerTable(storage), indents = new IntegerTable(storage), backgrounds = new IntegerTable(storage);
  const snapping = new IntegerTable(storage), textAlignments = new IntegerTable(storage), boxes = new IntegerTable(storage), lastAlignments = new IntegerTable(storage), keeps = new IntegerTable(storage), keepLines = new IntegerTable(storage), widows = new IntegerTable(storage), hyphenation = new IntegerTable(storage);
  let defaultBox: RetainedParagraphBox = {borders: {}, padding: {}, joinBorder: true};
  const pageLayout = styles ? await retainOdfPageLayouts(styles, storage, signal) : undefined;
  const masterBreaks = new IntegerTable(storage), pageStarts = new IntegerTable(storage);
  const offset = styles?.count ?? 0;
  let defaultLeft: number | undefined, defaultRight = 0, defaultFirstLine: number | undefined;
  let defaultSnap = 1n, defaultBackground = 0n, defaultAlignment = 0n, defaultTextAlignment = 0n, defaultLastAlignment = 0n, defaultBreak = 0n, defaultPageStart = 0n, defaultKeep = 0n, defaultTogether = 0n, defaultWidow = 0n, defaultHyphenate = 0n, count = 0;
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const small = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range || range.length > 32) return undefined;
    let value = "";
    for await (const bytes of owner.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const properties = async (owner: OfficeXml, style: OfficeElement) => {
    let snap: bigint | undefined, background: bigint | undefined, alignment: bigint | undefined, textAlignment: bigint | undefined, lastAlignment: bigint | undefined, pageBreak: bigint | undefined, pageStart: bigint | undefined, keepNext: bigint | undefined, together: bigint | undefined, widow: bigint | undefined, hyphenate: bigint | undefined, left: number | undefined, right: number | undefined, firstLine: number | undefined;
    const box: RetainedParagraphBox = {borders: {}, padding: {}};
    for await (const properties of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      const attributes = new Map<string, string>();
      for (const name of ["border", "border-top", "border-right", "border-bottom", "border-left", "padding", "padding-top", "padding-right", "padding-bottom", "padding-left"]) {
        const value = await small(owner, properties, name);
        if (value !== undefined) attributes.set(name, value);
      }
      Object.assign(box.borders, odfBorders(attributes, "paragraph"));
      for (const edge of ["top", "right", "bottom", "left"] as const) {
        const value = attributes.get(`padding-${edge}`) ?? attributes.get("padding");
        if (value !== undefined) {
          const points = odtLength(value);
          if (points < 0) throw new Error("Invalid ODT paragraph padding");
          box.padding[edge] = points;
        }
      }
      const join = await small(owner, properties, "join-border");
      if (join === "true" || join === "1") box.joinBorder = true;
      else if (join === "false" || join === "0") box.joinBorder = false;
      const grid = await small(owner, properties, "snap-to-layout-grid");
      if (grid === "true" || grid === "1") snap = 1n;
      else if (grid === "false" || grid === "0") snap = 0n;
      const color = await small(owner, properties, "background-color");
      // Legacy transparent paragraph backgrounds inherit the parent/default fill.
      if (color?.length === 7 && color[0] === "#" && Array.from(color.slice(1)).every(char => "0123456789abcdefABCDEF".includes(char))) background = BigInt(parseInt(color.slice(1), 16) + 1);
      const value = await small(owner, properties, "text-align");
      if (value !== undefined) alignment = value === "center" ? 1n : value === "right" || value === "end" ? 2n : value === "justify" ? 3n : 0n;
      const vertical = await small(owner, properties, "vertical-align");
      const verticalIndex = docxTextAlignments.findIndex(value => value === (vertical === "middle" ? "center" : vertical));
      if (verticalIndex >= 0) textAlignment = BigInt(verticalIndex);
      const last = await small(owner, properties, "text-align-last");
      if (last !== undefined) lastAlignment = last === "justify" ? 1n : last === "center" ? 2n : 0n;
      const margin = await small(owner, properties, "margin-left"), indent = await small(owner, properties, "text-indent");
      if (margin !== undefined) left = odtLength(margin);
      const rightMargin = await small(owner, properties, "margin-right");
      if (rightMargin !== undefined) right = odtLength(rightMargin);
      if (indent !== undefined) firstLine = odtLength(indent);
      // Cache unspecified (0), explicit auto (1), and always (2) separately.
      const keep = await small(owner, properties, "keep-with-next");
      if (keep === "always" || keep === "auto") keepNext = keep === "always" ? 2n : 1n;
      const keepTogether = await small(owner, properties, "keep-together");
      if (keepTogether === "always" || keepTogether === "auto") together = keepTogether === "always" ? 2n : 1n;
      const count = await small(owner, properties, "widows");
      if (count !== undefined && Number.isInteger(Number(count)) && Number(count) >= 0) widow = Number(count) > 0 ? 2n : 1n;
      const start = await small(owner, properties, "page-number");
      // Zero masks inherited numbering without restarting the logical sequence.
      if (start === "auto") pageStart = 0n;
      else if (start !== undefined && Number.isSafeInteger(Number(start)) && Number(start) > 0) pageStart = BigInt(Number(start));
      const before = await small(owner, properties, "break-before"), after = await small(owner, properties, "break-after");
      // Both attributes specify one inherited break property; auto masks either
      // direction from a parent. Cache none (0), page before (1), page after (2), or column before (3).
      if (before !== undefined || after !== undefined) pageBreak = before === "page" ? 1n : before === "column" ? 3n : after === "page" ? 2n : 0n;
    }
    for await (const properties of owner.elements(style.open + 1, style.end, ["text-properties"], true)) {
      const value = await small(owner, properties, "hyphenate");
      if (value === "true" || value === "1") hyphenate = 1n;
      else if (value === "false" || value === "0") hyphenate = 0n;
    }
    return {hyphenate, snap, background, alignment, textAlignment, lastAlignment, pageBreak, pageStart, keepNext, together, widow, left, right, firstLine, box};
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, style, "family") !== "paragraph") continue;
      if (await owner.name(style.name) === "default-style") {
        const value = await properties(owner, style);
        defaultBox = {...defaultBox, ...value.box, borders: {...defaultBox.borders, ...value.box.borders}, padding: {...defaultBox.padding, ...value.box.padding}};
        defaultSnap = value.snap ?? defaultSnap;
        defaultBackground = value.background ?? defaultBackground;
        defaultAlignment = value.alignment ?? defaultAlignment;
        defaultTextAlignment = value.textAlignment ?? defaultTextAlignment;
        defaultLastAlignment = value.lastAlignment ?? defaultLastAlignment;
        defaultBreak = value.pageBreak ?? defaultBreak;
        defaultPageStart = value.pageStart ?? defaultPageStart;
        defaultKeep = value.keepNext ?? defaultKeep;
        defaultTogether = value.together ?? defaultTogether;
        defaultWidow = value.widow ?? defaultWidow;
        defaultHyphenate = value.hyphenate ?? defaultHyphenate;
        defaultLeft = value.left ?? defaultLeft;
        defaultRight = value.right ?? defaultRight;
        defaultFirstLine = value.firstLine ?? defaultFirstLine;
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) {
        await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first});
        count++;
      }
    }
  }
  return async (paragraph: OfficeElement, owner = content) => {
    let box: RetainedParagraphBox = {borders: {}, padding: {}};
    let boxResolved = false;
    let snap: bigint | undefined, background: bigint | undefined, masterBreak: bigint | undefined;
    let left: number | undefined, right: number | undefined, firstLine: number | undefined;
    let name = await key(owner, paragraph, "style-name"), value: bigint | undefined, textAlignment: bigint | undefined, lastAlignment: bigint | undefined, pageBreak: bigint | undefined, pageStart: bigint | undefined, keepNext: bigint | undefined, together: bigint | undefined, widow: bigint | undefined, hyphenate: bigint | undefined, first: number | undefined;
    const hanging = noteDefaults && (!name || await noteDefaults(name));
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT paragraph style inheritance cycle");
      first ??= span.position;
      if (!boxResolved) {
        const size = Number(await boxes.get(BigInt(span.position * 2 + 1)));
        if (size) {
          const cached: RetainedParagraphBox = JSON.parse(new TextDecoder().decode(await storage.read(Number(await boxes.get(BigInt(span.position * 2))), size)));
          box = {...cached, ...box, borders: {...cached.borders, ...box.borders}, padding: {...cached.padding, ...box.padding}};
          boxResolved = true;
        }
      }
      snap ??= await snapping.get(BigInt(span.position));
      background ??= await backgrounds.get(BigInt(span.position));
      value ??= await alignments.get(BigInt(span.position));
      textAlignment ??= await textAlignments.get(BigInt(span.position));
      lastAlignment ??= await lastAlignments.get(BigInt(span.position));
      pageBreak ??= await breaks.get(BigInt(span.position));
      pageStart ??= await pageStarts.get(BigInt(span.position));
      keepNext ??= await keeps.get(BigInt(span.position));
      together ??= await keepLines.get(BigInt(span.position));
      widow ??= await widows.get(BigInt(span.position));
      hyphenate ??= await hyphenation.get(BigInt(span.position));
      masterBreak ??= await masterBreaks.get(BigInt(span.position));
      const cached = await indents.get(BigInt(span.position));
      if (cached !== undefined) {
        const bytes = await storage.read(Number(cached), 24), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        left ??= view.getFloat64(0); firstLine ??= view.getFloat64(8); right ??= view.getFloat64(16);
      }
      if (snap !== undefined && boxResolved && value !== undefined && textAlignment !== undefined && lastAlignment !== undefined && pageBreak !== undefined && pageStart !== undefined && keepNext !== undefined && together !== undefined && widow !== undefined && hyphenate !== undefined && left !== undefined && right !== undefined && firstLine !== undefined && background !== undefined && masterBreak !== undefined) break;
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        const direct = await properties(owner, style);
        if (!boxResolved) box = {...direct.box, ...box, borders: {...direct.box.borders, ...box.borders}, padding: {...direct.box.padding, ...box.padding}};
        // A valid page-style assignment breaks even when break-before is auto.
        if (masterBreak === undefined) {
          const master = await key(owner, style, "master-page-name");
          if (master?.size) {
            const layout = await pageLayout?.(master);
            masterBreak = layout ? layout.size.sectionType === "oddPage" ? 2n : layout.size.sectionType === "evenPage" ? 3n : 1n : 0n;
          }
        }
        snap ??= direct.snap;
        background ??= direct.background;
        value ??= direct.alignment;
        textAlignment ??= direct.textAlignment;
        lastAlignment ??= direct.lastAlignment;
        pageBreak ??= direct.pageBreak;
        pageStart ??= direct.pageStart;
        keepNext ??= direct.keepNext;
        together ??= direct.together;
        widow ??= direct.widow;
        hyphenate ??= direct.hyphenate;
        left ??= direct.left; right ??= direct.right; firstLine ??= direct.firstLine;
        if (snap === undefined || !boxResolved || value === undefined || textAlignment === undefined || lastAlignment === undefined || pageBreak === undefined || pageStart === undefined || keepNext === undefined || together === undefined || widow === undefined || hyphenate === undefined || left === undefined || right === undefined || firstLine === undefined || background === undefined || masterBreak === undefined) name = await key(owner, style, "parent-style-name");
      }
      if (snap !== undefined && boxResolved && value !== undefined && textAlignment !== undefined && lastAlignment !== undefined && pageBreak !== undefined && pageStart !== undefined && keepNext !== undefined && together !== undefined && widow !== undefined && hyphenate !== undefined && left !== undefined && right !== undefined && firstLine !== undefined && background !== undefined && masterBreak !== undefined) break;
    }
    box = {...defaultBox, ...box, borders: {...defaultBox.borders, ...box.borders}, padding: {...defaultBox.padding, ...box.padding}};
    snap ??= defaultSnap;
    background ??= defaultBackground;
    value ??= defaultAlignment;
    textAlignment ??= defaultTextAlignment;
    lastAlignment ??= defaultLastAlignment;
    pageBreak ??= defaultBreak;
    pageStart ??= defaultPageStart;
    keepNext ??= defaultKeep;
    together ??= defaultTogether;
    widow ??= defaultWidow;
    hyphenate ??= defaultHyphenate;
    left ??= defaultLeft ?? (hanging ? 17 : 0);
    firstLine ??= defaultFirstLine ?? (hanging ? -17 : 0);
    right ??= defaultRight;
    if (first !== undefined) {
      const boxBytes = new TextEncoder().encode(JSON.stringify(box));
      await boxes.set(BigInt(first * 2), BigInt(await storage.append(boxBytes)));
      await boxes.set(BigInt(first * 2 + 1), BigInt(boxBytes.length));
      await snapping.set(BigInt(first), snap);
      await backgrounds.set(BigInt(first), background);
      await alignments.set(BigInt(first), value);
      await textAlignments.set(BigInt(first), textAlignment);
      await lastAlignments.set(BigInt(first), lastAlignment);
      await breaks.set(BigInt(first), pageBreak);
      await pageStarts.set(BigInt(first), pageStart);
      await keeps.set(BigInt(first), keepNext);
      await keepLines.set(BigInt(first), together);
      await widows.set(BigInt(first), widow);
      await hyphenation.set(BigInt(first), hyphenate);
      await masterBreaks.set(BigInt(first), masterBreak ?? 0n);
      const bytes = new Uint8Array(24), view = new DataView(bytes.buffer);
      view.setFloat64(0, left); view.setFloat64(8, firstLine); view.setFloat64(16, right);
      await indents.set(BigInt(first), BigInt(await storage.append(bytes)));
    }
    return {pageNumberStart: pageStart ? Number(pageStart) : undefined, hyphenate: hyphenate === 1n, snapToGrid: snap === 1n, box, textAlignment, centerLastLine: value === 3n && lastAlignment === 2n, background: background ? (background - 1n).toString(16).padStart(6, "0") : undefined, indent: {left, firstLine, right}, alignment: value === 1n ? "center" as const : value === 2n ? "right" as const : value === 3n ? lastAlignment === 1n ? "distribute" as const : "both" as const : undefined, breakBefore: pageBreak === 1n || !!masterBreak, columnBreakBefore: pageBreak === 3n && !masterBreak, sectionType: masterBreak === 2n ? "oddPage" as const : masterBreak === 3n ? "evenPage" as const : undefined, breakAfter: pageBreak === 2n, keepNext: keepNext === 0n ? undefined : keepNext === 2n, keepLines: together === 0n ? undefined : together === 2n, widowControl: widow === 0n ? undefined : widow === 2n};
  };
}
