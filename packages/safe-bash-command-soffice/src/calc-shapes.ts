import { PdfDocument, cosArray, cosDict, cosName, cosNumber, dictSet, renderDisplayListToPngSteps } from "@poe-code/pdf-ast";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import type { Workbook, Sheet, ImportedValue, CapabilityContext } from "@poe-code/spreadsheet-engine";
import { SsconvertError } from "@poe-code/spreadsheet-engine";
import { odfAttributes, odfChildren, odfObject, odfNamespaces } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";
import { parseXml } from "@poe-code/safe-fs/xml";

function length(value: string | undefined, fallback = 0): number {
  if (value === undefined) return fallback;
  const factor = { pt: 1, cm: 72 / 2.54, mm: 72 / 25.4, in: 72, pc: 12 }[value.slice(-2)];
  const result = Number(value.slice(0, -2)) * (factor ?? NaN);
  if (!Number.isFinite(result)) throw new Error("Invalid Calc shape dimensions");
  return result;
}
function color(value: string): number[] {
  if (value.length !== 7 || value[0] !== "#" || !Array.from(value.slice(1)).every(c => "0123456789abcdefABCDEF".includes(c)))
    throw new Error("Invalid Calc shape color");
  return [1, 3, 5].map(offset => Number.parseInt(value.slice(offset, offset + 2), 16) / 255);
}
const node = (name: string, attributes: Record<string, string>, children: ImportedValue[] = [], text = "", namespace = "http://www.gnumeric.org/v10.dtd"): ImportedValue =>
  ({ name, namespace, attributes: Object.entries(attributes).map(([name, value]) => ({ name, value, namespace: "" })), children, text });

/** Keep worksheet photos and ODS ellipses in the positioned, clipped chart picture path. */
export async function calcShapes(book: Workbook, sheet: Sheet, context: CapabilityContext, format: "pdf" | "html" = "pdf"): Promise<NonNullable<Sheet["unsupportedRecords"]>> {
  const tick = printWork(context), styles = new Map<string, ImportedValue>(), gradients = new Map<string, ImportedValue>();
  let defaults: ImportedValue | undefined;
  const is = (value: ImportedValue | undefined, namespace: string, name: string) => odfObject(value)?.namespace === odfNamespaces[namespace] && odfObject(value)?.name === name;
  for (const record of book.unsupportedRecords ?? []) {
    tick();
    if (!["styles", "automatic-styles"].includes(record.kind)) continue;
    for (const value of odfChildren(odfObject(record.data)?.xml)) {
      tick();
      const a = odfAttributes(value, odfNamespaces.style);
      if (a.family === "graphic") {
        if (is(value, "style", "default-style")) defaults = value;
        else if (is(value, "style", "style") && a.name) styles.set(a.name, value);
      }
      if (is(value, "draw", "gradient")) gradients.set(odfAttributes(value, odfNamespaces.draw).name!, value);
    }
  }
  function properties(style: ImportedValue | undefined): Record<string, string> {
    const value = odfChildren(style).find(value => is(value, "style", "graphic-properties"));
    return { ...odfAttributes(value, odfNamespaces.draw), ...odfAttributes(value, odfNamespaces.svg), ...odfAttributes(value, odfNamespaces.style) };
  }
  const output: NonNullable<Sheet["unsupportedRecords"]>[number][] = [];
  for (const record of sheet.unsupportedRecords ?? []) {
    tick();
    if (record.kind === "formControls") {
      const parts = odfObject(record.data)?.parts;
      let nonprinting = false;
      if (Array.isArray(parts)) for (const value of parts) {
        const part = odfObject(value);
        if (part?.relation !== "vmlDrawing" || typeof part.content !== "string") continue;
        const pending = [parseXml(part.content)];
        while (pending.length) {
          tick();
          const node = pending.pop()!;
          if (node.namespace === "urn:schemas-microsoft-com:office:excel" && node.localName === "ClientData"
            && node.attributes.some(attribute => attribute.localName === "ObjectType" && attribute.value !== "Note")) {
            if (!node.children.some(child => child.namespace === node.namespace && child.localName === "PrintObject" && child.text.trim() === "False"))
              throw new Error(`Unsupported XLSX legacy form control in '${sheet.name}': PDF export would lose controls or captions`);
            nonprinting = true;
          }
          pending.push(...node.children);
        }
      }
      if (!nonprinting) throw new Error(`Unsupported XLSX legacy form control in '${sheet.name}': PDF export would lose controls or captions`);
    }
    if (record.kind === "wsDr") {
      const rendered = new Set<ImportedValue>();
      const child = (value: ImportedValue | undefined, name: string) => odfChildren(value).find(value => odfObject(value)?.name === name);
      const axis = (kind: "row" | "column", index: number) => {
        if (!Number.isSafeInteger(index) || index < 0) throw new Error("Invalid XLSX worksheet photo anchor");
        const fallback = Number(sheet.view?.[kind === "row" ? "defaultRowHeight" : "defaultColumnWidth"] ?? (kind === "row" ? 12.75 : 48));
        let position = index * fallback;
        for (const entry of (kind === "row" ? sheet.rows : sheet.columns) ?? []) {
          tick();
          if (entry.index < index) position += Math.min(index - entry.index, entry.repetitions ?? 1) * ((entry.hidden ? 0 : entry.sizePoints ?? fallback) - fallback);
        }
        return position;
      };
      for (const anchor of odfChildren(record.data)) {
        tick();
        const picture = child(anchor, "pic");
        if (!picture) continue;
        const mode = odfObject(anchor)?.name;
        if (mode !== "oneCellAnchor" && mode !== "twoCellAnchor") continue;
        const endpoint = (name: string) => {
          const value = child(anchor, name);
          const number = (name: string, fallback?: number) => {
            const text = odfObject(child(value, name))?.text;
            return text === undefined ? fallback ?? NaN : Number(text);
          };
          return { x: axis("column", number("col")) + number("colOff", 0) / 12700,
            y: axis("row", number("row")) + number("rowOff", 0) / 12700 };
        };
        const start = endpoint("from"), extent = odfAttributes(child(anchor, "ext"));
        const end = mode === "twoCellAnchor" ? endpoint("to") : { x: start.x + Number(extent.cx) / 12700, y: start.y + Number(extent.cy) / 12700 };
        const width = end.x - start.x, height = end.y - start.y;
        if (![start.x, start.y, width, height].every(Number.isFinite) || start.x < 0 || start.y < 0 || width <= 0 || height <= 0)
          throw new Error("Invalid XLSX worksheet photo dimensions");
        const blip = child(child(picture, "blipFill"), "blip"), namespaces = odfObject(odfObject(blip)?.attributeNamespaces);
        const id = Object.entries(odfAttributes(blip)).find(([key]) => key.slice(key.indexOf(":") + 1) === "embed"
          && namespaces?.[key] === "http://schemas.openxmlformats.org/officeDocument/2006/relationships")?.[1];
        const image = id && odfObject(odfObject(record.data)?.images)?.[id];
        if (typeof image !== "string") throw new Error("Missing XLSX worksheet photo resource");
        tick(image.length);
        output.push({ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: node("Objects", {}, [node("SheetObjectImage", {
          ObjectOffset: `${start.x} ${start.y} ${width} ${height}`, AnchorMode: "2"
        }, [node("Content", {}, [], image, "")])]) });
        rendered.add(picture);
      }
      const pending = [record.data];
      while (pending.length) {
        tick();
        const value = pending.pop(), shape = odfObject(value);
        if (shape?.name === "graphicData" && shape.namespace === "http://schemas.openxmlformats.org/drawingml/2006/main"
          && odfAttributes(value).uri === "http://schemas.openxmlformats.org/drawingml/2006/diagram")
          throw new Error(`Unsupported XLSX SmartArt diagram in '${sheet.name}': PDF export would lose diagrams`);
        if (shape?.name === "pic" && shape.namespace === odfObject(record.data)?.namespace && !rendered.has(value!))
          throw new Error(`Unsupported XLSX worksheet photo in '${sheet.name}': PDF export would lose images`);
        if (shape?.name === "sp" && shape.namespace === odfObject(record.data)?.namespace)
          throw new Error(`Unsupported XLSX worksheet shape in '${sheet.name}': PDF export would lose shapes or text boxes`);
        for (const child of odfChildren(value)) { tick(); pending.push(child); }
      }
    }
    if (record.source !== "Gnumeric_OpenCalc:openoffice" || ["table", "table-cell"].includes(record.kind)) continue;
    const root = odfObject(record.data)?.xml;
    const pending = [root];
    while (pending.length) {
      tick();
      const value = pending.pop();
      if (is(value, "table", "detective"))
        throw new SsconvertError("unsupported-feature", "ODS PDF export would lose formula-tracing arrows and range markers");
      if (is(value, "draw", "frame") && !odfChildren(value).some(child => is(child, "draw", "object"))) {
        const image = odfChildren(value).find(child => is(child, "draw", "image"));
        if (image) {
          const href = odfAttributes(image, odfNamespaces.xlink).href;
          const path = href && decodeURIComponent(href).split("/").filter(part => part !== ".").join("/");
          if (!path || path.startsWith("/") || path.includes(":") || path.includes("\\") || path.split("/").includes(".."))
            throw new Error("Invalid ODS worksheet photo target");
          const resource = odfObject(book.unsupportedRecords?.find(record => record.kind === "embedded-resource" && odfObject(record.data)?.path === path)?.data);
          if (resource?.encoding !== "hex" || typeof resource.bytes !== "string") throw new Error("Missing ODS worksheet photo resource");
          tick(resource.bytes.length);
          let binary = "";
          for (let i = 0; i < resource.bytes.length; i += 2) binary += String.fromCharCode(Number.parseInt(resource.bytes.slice(i, i + 2), 16));
          if (!binary.startsWith("\x89PNG") && !binary.startsWith("\xff\xd8")) throw new Error("Unsupported ODS worksheet photo format");
          const svg = odfAttributes(value, odfNamespaces.svg), anchor = odfObject(record.data);
          const axis = (kind: "row" | "column", index: number) => {
            const fallback = kind === "row" ? 12.75 : 48;
            let position = index * fallback;
            for (const entry of (kind === "row" ? sheet.rows : sheet.columns) ?? []) {
              tick();
              if (entry.index < index) position += Math.min(index - entry.index, entry.repetitions ?? 1) * ((entry.hidden ? 0 : entry.sizePoints ?? fallback) - fallback);
            }
            return position;
          };
          const x = axis("column", Number(anchor?.column ?? 0)) + length(svg.x), y = axis("row", Number(anchor?.row ?? 0)) + length(svg.y);
          const width = length(svg.width), height = length(svg.height);
          if (!(width > 0 && height > 0)) throw new Error("Invalid ODS worksheet photo dimensions");
          output.push({ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: node("Objects", {}, [node("SheetObjectImage", {
            ObjectOffset: `${x} ${y} ${width} ${height}`, AnchorMode: "2"
          }, [node("Content", {}, [], btoa(binary), "")])]) });
        }
      }
      if (format === "pdf" && is(value, "draw", "polygon"))
        throw new Error(`Unsupported ODS polygon in '${sheet.name}': PDF export would lose shapes`);
      if (format === "pdf" && is(value, "draw", "control"))
        throw new Error(`Unsupported ODS worksheet control in '${sheet.name}': PDF export would lose controls or captions`);
      for (const child of odfChildren(value)) { tick(); pending.push(child); }
    }
    if (!is(root, "table", "shapes")) continue;
    const ellipses = odfChildren(root).filter(value => is(value, "draw", "ellipse"));
    ellipses.sort((a, b) => Number(odfAttributes(a, odfNamespaces.draw)["z-index"] ?? 0) - Number(odfAttributes(b, odfNamespaces.draw)["z-index"] ?? 0));
    for (const ellipse of ellipses) {
      tick();
      const draw = odfAttributes(ellipse, odfNamespaces.draw), svg = odfAttributes(ellipse, odfNamespaces.svg);
      if (draw.display === "none" || draw.display === (format === "pdf" ? "screen" : "printer")) continue;
      let style = styles.get(draw["style-name"] ?? ""), paint: Record<string, string> = {};
      const seen = new Set<ImportedValue>();
      while (style) {
        tick();
        if (seen.has(style)) throw new Error("Cyclic Calc graphic style");
        seen.add(style);
        paint = { ...properties(style), ...paint };
        style = styles.get(odfAttributes(style, odfNamespaces.style)["parent-style-name"] ?? "");
      }
      paint = { ...properties(defaults), ...paint };
      if (format === "pdf" && paint["print-content"] === "false") continue;
      const x = length(svg.x), y = length(svg.y), width = length(svg.width), height = length(svg.height);
      const stroke = paint.stroke !== "none", strokeWidth = stroke ? length(paint["stroke-width"], 0.75) : 0;
      if (!(width > 0 && height > 0 && strokeWidth >= 0)) throw new Error("Invalid Calc shape dimensions");
      const pad = strokeWidth / 2, left = Math.min(x, pad), top = Math.min(y, pad);
      const w = width + left + pad, h = height + top + pad;
      tick(Math.ceil(w * h * 16));
      const document = PdfDocument.create(), page = document.addPage([w, h]);
      // Four cubic arcs describe the ellipse; padding retains the complete outline.
      const rx = width / 2, ry = height / 2, cx = left + rx, cy = pad + ry, k = 4 * (Math.SQRT2 - 1) / 3;
      const path = `${cx + rx} ${cy} m ${cx + rx} ${cy + k * ry} ${cx + k * rx} ${cy + ry} ${cx} ${cy + ry} c ` +
        `${cx - k * rx} ${cy + ry} ${cx - rx} ${cy + k * ry} ${cx - rx} ${cy} c ` +
        `${cx - rx} ${cy - k * ry} ${cx - k * rx} ${cy - ry} ${cx} ${cy - ry} c ` +
        `${cx + k * rx} ${cy - ry} ${cx + rx} ${cy - k * ry} ${cx + rx} ${cy} c h`;
      let content = "";
      if (paint.fill === "gradient") {
        const gradient = gradients.get(paint["fill-gradient-name"] ?? ""), a = odfAttributes(gradient, odfNamespaces.draw);
        if (a.style !== "linear") throw new Error("Unsupported Calc ellipse gradient");
        const percent = (value: string | undefined, fallback: number) => {
          const n = value === undefined ? fallback : value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : NaN;
          if (!(n >= 0 && n <= 1)) throw new Error("Invalid Calc gradient percentage");
          return n;
        };
        const angle = Number(a.angle ?? 0) * Math.PI / 1800;
        if (!Number.isFinite(angle)) throw new Error("Invalid Calc gradient angle");
        // ODF's zero-degree gradient runs top to bottom; positive angles turn toward the right.
        const dx = Math.sin(angle), dy = -Math.cos(angle), span = Math.abs(dx) * width + Math.abs(dy) * height;
        const border = percent(a.border, 0), numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
        dictSet(page.pageDict, "Resources", cosDict({ Shading: cosDict({ Fill: cosDict({
          ShadingType: cosNumber(2), ColorSpace: cosName("DeviceRGB"),
          Coords: numbers([cx + dx * span * (border - 0.5), cy + dy * span * (border - 0.5), cx + dx * span / 2, cy + dy * span / 2]),
          Function: cosDict({ FunctionType: cosNumber(2), Domain: numbers([0, 1]), N: cosNumber(1),
            C0: numbers(color(a["start-color"] ?? "#000000").map(c => c * percent(a["start-intensity"], 1))),
            C1: numbers(color(a["end-color"] ?? "#ffffff").map(c => c * percent(a["end-intensity"], 1))) }),
          Extend: cosArray([{ kind: "boolean", value: true }, { kind: "boolean", value: true }])
        }) }) }));
        content += `q ${path} W n /Fill sh Q\n`;
      } else if (paint.fill !== "none") content += `q ${color(paint["fill-color"] ?? "#729fcf").join(" ")} rg ${path} f Q\n`;
      if (stroke) content += `q ${color(paint["stroke-color"] ?? "#000000").join(" ")} RG ${strokeWidth} w ${path} S Q\n`;
      page.setRawContentStream(content);
      const bytes = await drainCooperativeSteps(renderDisplayListToPngSteps(page.evaluateDisplayList(), { scale: 2, transparent: true }), context.signal);
      tick(bytes.length);
      let encoded = "";
      for (let offset = 0; offset < bytes.length; offset += 8192) encoded += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
      output.push({ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: node("Objects", {}, [node("SheetObjectImage", {
        ObjectOffset: `${x - left} ${y - top} ${w} ${h}`, AnchorMode: "2"
      }, [node("Content", {}, [], btoa(encoded), "")])]) });
    }
  }
  return output;
}
