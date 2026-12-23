import type { PagedStorage } from "@poe-code/safe-fs/storage";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { retainXmlText } from "./retained-xml-text.js";
import { odtLength } from "./odt-length.js";
import type { DocxTabStop } from "./docx-tab-stops.js";

/** Keep named styles in caller storage; materialize only a bounded paragraph's stops. */
export async function retainOdtTabs(content: OfficeXml, styles: OfficeXml | undefined, storage: PagedStorage, signal: AbortSignal) {
  const named = new SpanMap(storage, signal), offset = styles?.count ?? 0;
  let count = 0;
  const defaults: {distance?: number; stops?: DocxTabStop[]} = {};
  const key = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    return range ? retainXmlText(storage, owner.xml.read(range), signal, false) : undefined;
  };
  const small = async (owner: OfficeXml, element: OfficeElement, name: string) => {
    const range = await owner.attribute(element, name);
    if (!range) return undefined;
    if (range.length > 64) throw new Error("Invalid ODT tab attribute");
    let value = "";
    for await (const bytes of owner.xml.value(range, true)) value += new TextDecoder().decode(bytes);
    return value;
  };
  const properties = async (owner: OfficeXml, style: OfficeElement) => {
    const result: typeof defaults = {};
    for await (const paragraph of owner.elements(style.open + 1, style.end, ["paragraph-properties"], true)) {
      const distance = await small(owner, paragraph, "tab-stop-distance");
      if (distance !== undefined) {
        // Writer stores the interval as integer twips before generating stops.
        result.distance = Math.round(odtLength(distance) * 20) / 20;
        if (result.distance <= 0) throw new Error("Invalid ODT tab distance");
      }
      for await (const tabs of owner.elements(paragraph.open + 1, paragraph.end, ["tab-stops"], true)) {
        result.stops = [];
        for await (const stop of owner.elements(tabs.open + 1, tabs.end, ["tab-stop"], true)) {
          if (result.stops.length >= 64) throw new Error("Unsupported ODT tab stops: more than 64 stops");
          const position = odtLength(await small(owner, stop, "position"));
          const type = await small(owner, stop, "type");
          const decimalCharacter = type === "char" ? (await small(owner, stop, "char"))?.[0] || "," : undefined;
          const style = await small(owner, stop, "leader-style");
          // Writer disables fill when style is absent/none; otherwise the first
          // explicit character overrides the style's dot/underscore default.
          const text = style && style !== "none" ? await small(owner, stop, "leader-text") : undefined;
          const character = !style || style === "none" ? "" : text?.[0] ?? (style === "dotted" ? "." : "_");
          const leader = character === "." ? "dot" : character === "-" ? "hyphen" : character === "_" ? "underscore" : character === "·" ? "middleDot" : undefined;
          // Custom ODT fills are PDF paint only, not Word/RTF leader enums.
          result.stops.push({position, alignment: type === "right" || type === "center" ? type : type === "char" ? "decimal" : "left",
            ...(decimalCharacter ? {decimalCharacter} : {}),
            ...(leader ? {leader} : character && character !== " " ? {leaderCharacter: character} : {})});
        }
      }
    }
    return result;
  };
  for (const owner of [styles, content]) if (owner) {
    for await (const style of owner.elements(0, owner.count, ["style", "default-style"], true)) {
      if (await small(owner, style, "family") !== "paragraph") continue;
      if (await owner.name(style.name) === "default-style") {
        // Writer accepts the default interval, but not custom default-style stops.
        const {distance} = await properties(owner, style);
        if (distance !== undefined) defaults.distance = distance;
        continue;
      }
      const name = await key(owner, style, "name");
      if (name) { await named.set(name, {position: style.first + (owner === content ? offset : 0), size: style.end + 1 - style.first}); count++; }
    }
  }
  // ODF's unauthored Writer default is 2 cm, in the same integer-twip units.
  const defaultDistance = defaults.distance ?? Math.round(144 / 2.54 * 20) / 20;
  return {defaultDistance, authoredDefaultDistance: defaults.distance, stops: async (paragraph: OfficeElement, width?: number, authoredOnly = false, origin = 0, right = Infinity): Promise<DocxTabStop[]> => {
    let name = await key(content, paragraph, "style-name"), result: typeof defaults = {};
    for (let visited = 0; name; visited++) {
      signal.throwIfAborted();
      const span = await named.get(name);
      if (!span) break;
      if (visited >= count) throw new Error("Invalid ODT paragraph style inheritance cycle");
      const owner = span.position >= offset ? content : styles!;
      const start = span.position - (owner === content ? offset : 0);
      name = undefined;
      for await (const style of owner.elements(start, start + span.size, ["style"], true)) {
        const inherited = await properties(owner, style);
        // Writer's RTF emits no clear for an empty list, so parent stops remain
        // effective on reread. Keep the PDF/DOCX empty-list interpretation.
        if (authoredOnly && inherited.stops?.length === 0) delete inherited.stops;
        result = {...inherited, ...result};
        name = await key(owner, style, "parent-style-name");
      }
    }
    // RTF keeps named/direct lists, but ignores document-default custom lists
    // and lets its importer supply the default grid.
    if (authoredOnly) return result.stops ?? [];
    result = {...defaults, ...result};
    // Resolve both explicit stops and the default grid from the signed text
    // margin once. First-line indentation never changes this origin.
    const distance = result.distance ?? defaultDistance, stops = (result.stops ?? []).map(stop => ({...stop, position: stop.position + origin}));
    if (width === undefined) return stops;
    // Writer ignores later authored stops beyond the paragraph edge, then uses
    // the ordinary left default grid. Its first stored stop is always eligible.
    // Filter before adding defaults so they never inherit authored alignment.
    stops.sort((a, b) => a.position - b.position);
    const outside = stops.findIndex((stop, index) => index > 0 && stop.position > right);
    if (outside >= 0) stops.length = outside;
    // Writer's default grid includes the text origin when the cursor is before
    // it. Authored stops take precedence; zero is only a default-grid stop.
    if (!stops.length) stops.push({position: origin, alignment: "left"});
    const last = Math.max(0, ...stops.map(stop => stop.position - origin));
    for (let position = origin + (Math.floor(last / distance) + 1) * distance; position < width; position += distance) {
      if (stops.length >= 64) throw new Error("Unsupported ODT tab stops: more than 64 stops");
      // With no authored list Writer stores the first default stop. Subsequent
      // grid positions (or every position after an authored list) are fallback.
      stops.push({position, alignment: "left", ...(result.stops?.length || position > origin + distance + 0.001 ? {automaticInterval: distance} : {})});
    }
    // A final stop clips tabs at the text area's edge instead of using Word's grid.
    stops.push({position: width, alignment: "left"});
    return stops;
  }};
}
