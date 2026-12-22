import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import type { RetainedXml } from "@poe-code/office-xml";
import { OfficeXml, SpanMap, type OfficeElement } from "./retained-office-xml.js";
import { odtLength } from "./odt-length.js";
import { odfBorders, type OdpCellBorders } from "./odp-cell-borders.js";

/** Body picture properties resolve graphic styles without retaining images in memory. */
export async function retainOdtImageProperties(xml: RetainedXml, stylesXml: RetainedXml | undefined, storage: PagedStorage, signal: AbortSignal): Promise<{crops: IntegerTable; monochrome: IntegerTable; grayscale: IntegerTable; watermark: IntegerTable; behindText: IntegerTable; wrapping: IntegerTable; outlines: SpanMap}> {
  const content = new OfficeXml(xml, storage, signal), definitions = stylesXml ? new OfficeXml(stylesXml, storage, signal) : undefined;
  await content.retain();
  if (definitions) await definitions.retain();
  const styles = new SpanMap(storage, signal), crops = new IntegerTable(storage), monochrome = new IntegerTable(storage), grayscale = new IntegerTable(storage), watermark = new IntegerTable(storage);
  const outlines = new SpanMap(storage, signal), behindText = new IntegerTable(storage), wrapping = new IntegerTable(storage);
  let defaultBorders: OdpCellBorders = {};
  let defaultMargins: Record<string, string> = {};
  let count = 0, fallback: string | undefined, defaultMode: string | undefined, defaultWrap: string | undefined, defaultRunThrough: string | undefined, defaultContour: string | undefined, defaultContourMode: string | undefined;
  const attribute = async (source: OfficeXml, element: OfficeElement, name: string, maximum = 4096) => {
    const range = await source.attribute(element, name);
    if (!range) return undefined;
    if (range.length > maximum) throw new Error("Invalid ODT picture crop attribute");
    let value = "";
    const decoder = new TextDecoder();
    for await (const bytes of source.xml.value(range, true)) value += decoder.decode(bytes, {stream: true});
    return value + decoder.decode();
  };
  const retain = async (value: string) => {
    const bytes = new TextEncoder().encode(value);
    return {position: await storage.append(bytes), size: bytes.length};
  };
  for (const source of [definitions, content]) if (source) {
    // styles.xml automatic styles belong to page stories, not the document body.
    for await (const scope of source.elements(0, source.count, source === content ? ["automatic-styles"] : ["styles"])) {
      for await (const style of source.elements(scope.open + 1, scope.end, ["style", "default-style"], true)) {
        if (await attribute(source, style, "family", 64) !== "graphic") continue;
        let clip: string | undefined, mode: string | undefined, wrap: string | undefined, runThrough: string | undefined, contour: string | undefined, contourMode: string | undefined;
        const borders = new Map<string, string>(), margins: Record<string, string> = {};
        for await (const properties of source.elements(style.open + 1, style.end, ["graphic-properties"], true)) {
          clip = await attribute(source, properties, "clip", 512) ?? clip;
          mode = await attribute(source, properties, "color-mode", 64) ?? mode;
          wrap = await attribute(source, properties, "wrap", 64) ?? wrap;
          contour = await attribute(source, properties, "wrap-contour", 64) ?? contour;
          contourMode = await attribute(source, properties, "wrap-contour-mode", 64) ?? contourMode;
          runThrough = await attribute(source, properties, "run-through", 64) ?? runThrough;
          const margin = await attribute(source, properties, "margin", 64);
          for (const side of ["left", "top", "right", "bottom"]) {
            const value = await attribute(source, properties, `margin-${side}`, 64) ?? margin;
            if (value !== undefined) margins[side] = value;
          }
          for (const name of ["border", "border-top", "border-left", "border-bottom", "border-right"]) {
            const value = await attribute(source, properties, name, 64);
            if (value !== undefined) borders.set(name, value);
          }
        }
        const edges = odfBorders(borders, "paragraph");
        if (await source.name(style.name) === "default-style") { fallback = clip ?? fallback; defaultMode = mode ?? defaultMode; defaultWrap = wrap ?? defaultWrap; defaultRunThrough = runThrough ?? defaultRunThrough; defaultContour = contour ?? defaultContour; defaultContourMode = contourMode ?? defaultContourMode; defaultBorders = {...defaultBorders, ...edges}; defaultMargins = {...defaultMargins, ...margins}; continue; }
        const name = await attribute(source, style, "name");
        if (name === undefined) continue;
        const parent = await attribute(source, style, "parent-style-name");
        await styles.set(await retain(name), await retain(JSON.stringify({clip, mode, wrap, runThrough, contour, contourMode, parent, borders: edges, margins})));
        count++;
      }
    }
  }
  for await (const frame of content.elements(0, content.count, ["frame"], true)) {
    let name = await attribute(content, frame, "style-name"), clip: string | undefined, mode: string | undefined, wrap: string | undefined, runThrough: string | undefined, contour: string | undefined, contourMode: string | undefined, remaining = count;
    let borders: OdpCellBorders = {};
    let margins: Record<string, string> = {};
    while (name !== undefined) {
      signal.throwIfAborted();
      const span = await styles.get(await retain(name));
      if (!span) break;
      if (!remaining--) throw new Error("Cyclic ODT picture crop style inheritance");
      const style = JSON.parse(new TextDecoder().decode(await storage.read(span.position, span.size))) as {clip?: string; mode?: string; wrap?: string; runThrough?: string; contour?: string; contourMode?: string; parent?: string; borders: OdpCellBorders; margins: Record<string, string>};
      clip ??= style.clip;
      mode ??= style.mode;
      wrap ??= style.wrap;
      contour ??= style.contour;
      contourMode ??= style.contourMode;
      runThrough ??= style.runThrough;
      borders = {...style.borders, ...borders};
      margins = {...style.margins, ...margins};
      name = style.parent;
    }
    borders = {...defaultBorders, ...borders};
    // Writer exports the first present edge and only the outer band of a double border.
    const border = borders.top ?? borders.left ?? borders.bottom ?? borders.right;
    if (border) await outlines.set(await retain(String(frame.name.start)), await retain(JSON.stringify({
      width: border.style === "double" ? border.width / 3 : border.width, color: border.color
    })));
    if ((mode ?? defaultMode) === "mono") await monochrome.set(BigInt(frame.name.start), 1n);
    if ((mode ?? defaultMode)?.trim() === "greyscale") await grayscale.set(BigInt(frame.name.start), 1n);
    if ((mode ?? defaultMode)?.trim() === "watermark") await watermark.set(BigInt(frame.name.start), 1n);
    if ((wrap ?? defaultWrap)?.trim() === "run-through" && (runThrough ?? defaultRunThrough)?.trim() === "background") await behindText.set(BigInt(frame.name.start), 1n);
    wrap = (wrap ?? defaultWrap)?.trim();
    if (wrap === "none" || wrap === "parallel" || wrap === "left" || wrap === "right" || wrap === "dynamic") {
      margins = {...defaultMargins, ...margins};
      const bytes = new Uint8Array(34), view = new DataView(bytes.buffer);
      view.setUint8(32, ["none", "parallel", "left", "right", "dynamic"].indexOf(wrap));
      // Contour selector: disabled, outside, full; keep the fixed-size record.
      view.setUint8(33, (contour ?? defaultContour)?.trim() === "true" ? (contourMode ?? defaultContourMode)?.trim() === "full" ? 2 : 1 : 0);
      for (const [index, side] of ["left", "top", "right", "bottom"].entries()) {
        // Writer stores frame distances in twips; DrawingML uses unsigned EMUs.
        const distance = Math.max(0, Math.round(odtLength(margins[side] ?? "0pt") * 20)) * 635;
        if (!Number.isSafeInteger(distance) || distance > 4294967295) throw new Error("Invalid ODT picture wrap distance");
        view.setFloat64(index * 8, distance);
      }
      await wrapping.set(BigInt(frame.name.start), BigInt(await storage.append(bytes)));
    }
    clip = (clip ?? fallback)?.trim();
    if (!clip || clip === "auto") continue;
    if (!clip.startsWith("rect(") || !clip.endsWith(")")) throw new Error("Invalid ODT picture crop");
    const edges = clip.slice(5, -1).replaceAll(",", " ").replaceAll("\t", " ").replaceAll("\n", " ").replaceAll("\r", " ").split(" ").filter(Boolean);
    if (edges.length !== 4) throw new Error("Invalid ODT picture crop");
    const values = edges.map(edge => {
      const value = edge === "auto" ? 0 : odtLength(edge) * 2540 / 72;
      // Writer stores authored physical crop distances in hundredths of a mm.
      const rounded = Math.trunc(value + (value < 0 ? -0.5 : 0.5));
      if (!Number.isSafeInteger(rounded)) throw new Error("Invalid ODT picture crop distance");
      return rounded;
    });
    if (values.every(value => value === 0)) continue;
    const bytes = new Uint8Array(32), view = new DataView(bytes.buffer);
    // ODF rect is top/right/bottom/left; DrawingML is left/top/right/bottom.
    for (const [index, value] of [values[3]!, values[0]!, values[1]!, values[2]!].entries()) view.setFloat64(index * 8, value);
    await crops.set(BigInt(frame.name.start), BigInt(await storage.append(bytes)));
  }
  return {crops, monochrome, grayscale, watermark, behindText, wrapping, outlines};
}
