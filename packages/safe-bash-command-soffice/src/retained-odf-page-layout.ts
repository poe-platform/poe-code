import { odtLength } from "./odt-length.js";
import type { PagedStorage } from "@poe-code/safe-fs/storage";
import type { DocxPageSize } from "./docx-page-size.js";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { retainXmlText } from "./retained-xml-text.js";

/** Writer and Impress resolve master names and page layouts in caller storage. */
export async function retainOdfPageLayouts(styles: OfficeXml, storage: PagedStorage, signal: AbortSignal) {
  const masters = new SpanMap(storage, signal), layouts = new SpanMap(storage, signal);
  const key = async (element: OfficeElement, name: string) => {
    const range = await styles.attribute(element, name);
    return range ? retainXmlText(storage, styles.xml.read(range), signal, false) : undefined;
  };
  const gridAttributes = async (element: OfficeElement) => {
    const values = new Map<string, string>();
    for (const name of ["mode", "standard-mode", "base-height", "ruby-height", "ruby-below", "lines", "base-width", "snap-to"]) {
      const range = await styles.attribute(element, `layout-grid-${name}`);
      if (!range) continue;
      if (range.length > 64) throw new Error("Invalid ODT line grid");
      let value = "";
      for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
      values.set(name, value.trim());
    }
    return values;
  };
  const defaultGrid = new Map<string, string>();
  for await (const layout of styles.elements(0, styles.count, ["default-page-layout"], true))
    for await (const properties of styles.elements(layout.open + 1, layout.end, ["page-layout-properties"], true))
      for (const [name, value] of await gridAttributes(properties)) defaultGrid.set(name, value);
  let firstMaster: OfficeElement | undefined;
  for await (const element of styles.elements(0, styles.count, ["master-page", "page-layout"], true)) {
    const master = await styles.name(element.name) === "master-page";
    if (master) firstMaster ??= element;
    const name = await key(element, "name");
    if (name) await (master ? masters : layouts).set(name, {position: element.first, size: element.end + 1 - element.first});
  }
  return async (selected?: SofficeSnapshot, notes = false) => {
    let master = firstMaster;
    if (selected?.size) {
      const span = await masters.get(selected);
      master = undefined;
      if (span) for await (const element of styles.elements(span.position, span.position + span.size, ["master-page"], true)) { master = element; break; }
    }
    if (!master) return undefined;
    let owner: OfficeElement | undefined = notes ? undefined : master;
    if (notes) for await (const element of styles.elements(master.open + 1, master.end, ["notes"], true)) { owner = element; break; }
    const layoutName = owner ? await key(owner, "page-layout-name") : undefined;
    const layout = layoutName ? await layouts.get(layoutName) : undefined;
    const size: Partial<DocxPageSize> = {};
    if (layout) for await (const element of styles.elements(layout.position, layout.position + layout.size, ["page-layout"], true)) {
      const usage = await styles.attribute(element, "page-usage");
      if (usage && usage.length <= 16) {
        let value = "";
        for await (const bytes of styles.xml.value(usage, true)) value += new TextDecoder().decode(bytes);
        if (value === "right") size.sectionType = "oddPage";
        else if (value === "left") size.sectionType = "evenPage";
      }
      break;
    }
    let properties: OfficeElement | undefined;
    if (layout) for await (const element of styles.elements(layout.position, layout.position + layout.size, ["page-layout-properties"], true)) {
      properties = element;
      const grid = new Map([...defaultGrid, ...await gridAttributes(element)]);
      if (grid.get("mode") === "line" || grid.get("mode") === "both") {
        const standard = ["true", "1"].includes(grid.get("standard-mode") ?? "false");
        const length = (name: string, fallback: number) => {
          const value = grid.get(name);
          // ODF measures pass through integer MM100 before Writer stores twips.
          const twips = value === undefined ? fallback : Math.round(Math.round(odtLength(value) * 2540 / 72) * 72 / 127);
          if (!Number.isFinite(twips) || twips < 0 || twips > 65535) throw new Error("Invalid ODT line grid height");
          return twips;
        };
        const base = Math.max(100, length("base-height", standard ? 312 : 400));
        const ruby = length("ruby-height", standard ? 0 : 200);
        const lines = Number(grid.get("lines") ?? (standard ? 44 : 20));
        if (!Number.isInteger(lines) || lines < 1 || lines > 32767) throw new Error("Invalid ODT line grid count");
        size.lineGrid = {pitch: (base + ruby) / 20, lines};
        if (grid.get("mode") === "both") {
          const width = standard ? length("base-width", 312) : base;
          if (!width) throw new Error("Invalid ODT character grid width");
          size.lineGrid.character = {width: width / 20, snap: !["false", "0"].includes(grid.get("snap-to") ?? "true")};
        }
        if (ruby) size.lineGrid.ruby = (["true", "1"].includes(grid.get("ruby-below") ?? "false") ? -ruby : ruby) / 20;
      }
      const orientation = await styles.attribute(element, "print-orientation");
      if (orientation && orientation.length <= 9) {
        let value = "";
        for await (const bytes of styles.xml.value(orientation, true)) value += new TextDecoder().decode(bytes);
        if (value === "portrait" || value === "landscape") size.orientation = value;
      }
      for (const dimension of ["width", "height"] as const) {
        const range = await styles.attribute(element, `page-${dimension}`);
        if (!range) continue;
        if (range.length > 64) throw new Error("Invalid ODT page dimension");
        let value = "";
        for await (const bytes of styles.xml.value(range, true)) value += new TextDecoder().decode(bytes);
        const factor = {in: 72, cm: 72 / 2.54, mm: 72 / 25.4, pt: 1, pc: 12}[value.slice(-2)];
        const points = Number(value.slice(0, -2)) * (factor ?? NaN);
        if (!Number.isFinite(points) || points <= 0) throw new Error("Invalid ODT page dimension");
        size[dimension] = points;
      }
      break;
    }
    return {master, properties, size, layout};
  };
}
