import { chartColor, chartStyleColors } from "./calc-chart-color.js";
import { calcRegression } from "./calc-regression.js";
import { createFormattingCapability } from "@poe-code/spreadsheet-engine/formatting";
import { drainCooperativeSteps } from "safe-bash-contracts/yield";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { odfGrammar, gnumericGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { PdfDocument, measureStandard14TextWidth, renderDisplayListToPngSteps, type PdfPathSegment, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet } from "@poe-code/pdf-ast";
import { type Workbook, type Sheet, type ImportedValue, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { odfObject, odfChildren } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { printWork } from "@poe-code/spreadsheet-engine/rendering/print/pagination";
import { readOdfStyles } from "@poe-code/spreadsheet-format-ods/odf";
import type { XmlElement } from "@poe-code/safe-fs/xml";

const children = odfChildren;
const child = (value: ImportedValue | undefined, name: string) => children(value).find(value => odfObject(value)?.name === name);
function attributes(value: ImportedValue | undefined): Record<string, string> {
  const attrs = odfObject(value)?.attributes;
  return Array.isArray(attrs) ? Object.fromEntries(attrs.map(value => { const a = odfObject(value)!; return [String(a.name), String(a.value)]; })) : attrs && typeof attrs === "object" ? attrs as Record<string, string> : {};
}
const length = (value: string | undefined, fallback = 0) => {
  if (!value) return fallback;
  const factor = { pt: 1, cm: 72 / 2.54, mm: 72 / 25.4, in: 72, pc: 12 }[value.slice(-2)];
  const number = Number(factor ? value.slice(0, -2) : value) * (factor ?? 1);
  if (!Number.isFinite(number) || number < 0) throw new Error("Invalid Calc chart dimensions");
  return number;
};
const text = (value: ImportedValue | undefined): string => String(odfObject(value)?.text ?? "") + children(value).map(text).join("");
const node = (name: string, attrs: Record<string, string>, nodes: ImportedValue[] = [], text = "", namespace = "http://www.gnumeric.org/v10.dtd"): ImportedValue =>
  ({ name, namespace, attributes: Object.entries(attrs).map(([name, value]) => ({ name, namespace: "", value })), children: nodes, text });

/** Preserve embedded Calc chart pictures within the spreadsheet paginator. */
export async function calcCharts(book: Workbook, sheet: Sheet, context: CapabilityContext): Promise<readonly NonNullable<Sheet["unsupportedRecords"]>[number][]> {
  const tick = printWork(context), output: NonNullable<Sheet["unsupportedRecords"]>[number][] = [];
  function descendants(value: ImportedValue | undefined, name: string): ImportedValue[] {
    tick();
    return [...(odfObject(value)?.name === name ? [value!] : []), ...children(value).flatMap(value => descendants(value, name))];
  }
  function cells(reference: string | undefined, odf: boolean, includeHidden = false) {
    if (!reference) return [];
    const parsed = parseExpression(odf ? `=[${reference}]` : `=${reference}`, { grammar: odf ? odfGrammar : gnumericGrammar,
      position: { sheet: sheet.id, row: 0, column: 0 }, workbook: book, signal: context.signal, onWork: tick, maximumDepth: context.limits.formulaDepth });
    if (!parsed.ok || parsed.document.root.kind !== "reference") throw new Error("Unsupported Calc chart data range");
    const { first, last = first } = parsed.document.root;
    const source = first.sheet === undefined ? sheet : book.sheets.find(s => s.name === first.sheet || s.id === first.sheet);
    if (!source || first.workbook !== undefined || last.sheet && last.sheet !== first.sheet || !first.row || !first.column || !last.row || !last.column)
      throw new Error("Unsupported Calc chart data range");
    const start = { row: first.row.value, column: first.column.value }, end = { row: last.row.value, column: last.column.value };
    const cells = new Map(source.cells.map(cell => [`${cell.row}:${cell.column}`, cell]));
    const hiddenRows = source.rows?.filter(row => row.hidden) ?? [];
    const hiddenColumns = source.columns?.filter(column => column.hidden) ?? [];
    const result: { cell: Sheet["cells"][number] | undefined; row: number; column: number }[] = [];
    for (let row = start.row; row <= end.row; row++) for (let column = start.column; column <= end.column; column++) {
      tick();
      if (!includeHidden && (hiddenRows.some(axis => { tick(); return axis.index <= row && row < axis.index + (axis.repetitions ?? 1); }) || hiddenColumns.some(axis => { tick(); return axis.index <= column && column < axis.index + (axis.repetitions ?? 1); }))) continue;
      result.push({ cell: cells.get(`${row}:${column}`), row, column });
    }
    return result;
  }
  async function values(reference: string | undefined, odf: boolean, includeHidden = false, formatted = false, categorySource?: string): Promise<string[]> {
    const result: string[] = [];
    const categories = new Map<number, string[]>();
    for (const { cell, row, column } of cells(reference, odf, includeHidden)) {
      const value = cell?.cachedResult ?? cell?.value;
      const label = value && value.kind !== "blank" ? formatted
        ? await (context.formatting ?? createFormattingCapability()).format(value, cell?.format ?? "General", context, { dateSystem: book.dateSystem ?? "1900" })
        : String(value.value) : "";
      if (categorySource) {
        // Levels run down rows for row series, across columns for column series.
        // Keep the observation even when every level is blank.
        const index = categorySource === "rows" ? column : row;
        const levels = categories.get(index) ?? [];
        levels.push(label);
        categories.set(index, levels);
      } else result.push(label);
    }
    return categorySource ? [...categories.values()].map(levels => levels.filter(Boolean).join(" / ")) : result;
  }
  const axis = (kind: "row" | "column", index: number) => {
    const fallback = Number(sheet.view?.[kind === "row" ? "defaultRowHeight" : "defaultColumnWidth"] ?? (kind === "row" ? 12.75 : 48));
    let result = index * fallback;
    for (const entry of (kind === "row" ? sheet.rows : sheet.columns) ?? []) { tick(); if (entry.index < index) result += Math.min(index - entry.index, entry.repetitions ?? 1) * ((entry.hidden ? 0 : entry.sizePoints ?? fallback) - fallback); }
    return result;
  };
  const charts: { xml: ImportedValue; x: number; y: number; width: number; height: number; odf: boolean; images?: ImportedValue | undefined; base?: string; document: ImportedValue; definitions?: ImportedValue | undefined }[] = [];
  for (const record of sheet.unsupportedRecords ?? []) {
    // Cell children are also retained inside whole-cell and print-range records.
    if (record.source === "Gnumeric_OpenCalc:openoffice" && !["table", "table-cell"].includes(record.kind)) for (const frame of descendants(odfObject(record.data)?.xml, "frame")) {
      const href = attributes(child(frame, "object")).href;
      if (!href) continue;
      const path = decodeURIComponent(href.startsWith("./") ? href.slice(2) : href) + "/content.xml";
      const embedded = book.unsupportedRecords?.find(r => r.kind === "embedded-document" && odfObject(r.data)?.path === path);
      const document = odfObject(embedded?.data)?.xml;
      const chart = descendants(document, "chart").find(value => attributes(value).class);
      if (!chart) throw new Error("Missing Calc chart data");
      const a = attributes(frame), anchor = odfObject(record.data);
      charts.push({ xml: chart, x: axis("column", Number(anchor?.column ?? 0)) + length(a.x), y: axis("row", Number(anchor?.row ?? 0)) + length(a.y), width: length(a.width), height: length(a.height), odf: true, base: path.slice(0, -11), document: document!, definitions: odfObject(book.unsupportedRecords?.find(r => r.kind === "embedded-document" && odfObject(r.data)?.path === path.slice(0, -11) + "styles.xml")?.data)?.xml });
    }
    if (record.kind === "chart-sheet") {
      const data = odfObject(record.data), xml = data?.xml;
      if (!xml) throw new Error("Missing Calc chart data");
      charts.push({ xml, x: 0, y: 0, width: Number(data?.width), height: Number(data?.height), odf: false, document: xml });
    }
    if (record.kind === "wsDr") for (const anchor of children(record.data)) {
      const reference = descendants(anchor, "chart")[0];
      if (!reference) continue;
      const namespaces = odfObject(odfObject(reference)?.attributeNamespaces);
      const id = Object.entries(attributes(reference)).find(([name]) => name.slice(name.indexOf(":") + 1) === "id"
        && namespaces?.[name] === "http://schemas.openxmlformats.org/officeDocument/2006/relationships")?.[1];
      const chart = sheet.unsupportedRecords?.find(r => r.kind === "chart" && odfObject(r.data)?.drawing === record.source && odfObject(r.data)?.id === id);
      const xml = odfObject(chart?.data)?.xml;
      if (!xml) throw new Error("Missing Calc chart data");
      const endpoint = (name: string) => {
        const value = child(anchor, name);
        return { x: axis("column", Number(text(child(value, "col")))) + Number(text(child(value, "colOff"))) / 12700,
          y: axis("row", Number(text(child(value, "row")))) + Number(text(child(value, "rowOff"))) / 12700 };
      };
      const start = endpoint("from"), end = endpoint("to"), extent = attributes(child(anchor, "ext"));
      const oneCell = odfObject(anchor)?.name === "oneCellAnchor";
      charts.push({ xml, ...start, width: oneCell ? Number(extent.cx) / 12700 : end.x - start.x,
        height: oneCell ? Number(extent.cy) / 12700 : end.y - start.y, odf: false, document: xml, images: odfObject(chart?.data)?.images });
    }
  }
  for (const { xml, x, y, width, height, odf, base, images, document: sourceDocument, definitions } of charts) {
    if (!(Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0)) throw new Error("Invalid Calc chart dimensions");
    tick(Math.ceil(width * height * 16));
    const allSeries = descendants(xml, odf ? "series" : "ser");
    const pie = odf ? attributes(xml).class === "chart:circle" : descendants(xml, "pieChart").length > 0;
    const line = odf ? attributes(xml).class === "chart:line" : descendants(xml, "lineChart").length > 0;
    const bar = odf ? attributes(xml).class === "chart:bar" : descendants(xml, "barChart").length > 0;
    const scatter = odf ? attributes(xml).class === "chart:scatter" : descendants(xml, "scatterChart").length > 0;
    const area = odf && attributes(xml).class === "chart:area";
    if (!odf && (line || bar)) allSeries.sort((a, b) => { tick(); return Number(attributes(child(a, "order")).val ?? 0) - Number(attributes(child(b, "order")).val ?? 0); });
    const series = allSeries[0];
    const cartesian = line || bar || scatter || area;
    if (!(pie || cartesian) || !series) throw new Error("Unsupported Calc chart type");
    const styles = new Map([...descendants(definitions, "style"), ...descendants(sourceDocument, "style")].map(style => [attributes(style).name, style]));
    const gradients = new Map([...descendants(definitions, "gradient"), ...descendants(sourceDocument, "gradient")].map(value => [attributes(value).name, attributes(value)]));
    const hatches = new Map([...descendants(definitions, "hatch"), ...descendants(sourceDocument, "hatch")].map(value => [attributes(value).name, attributes(value)]));
    const bitmaps = new Map([...descendants(definitions, "fill-image"), ...descendants(sourceDocument, "fill-image")].map(value => [attributes(value).name, attributes(value)]));
    const plotNode = descendants(xml, odf ? "plot-area" : "plotArea")[0];
    const plotProperties = attributes(child(styles.get(attributes(plotNode)["style-name"]), "chart-properties"));
    const barNode = child(plotNode, "barChart");
    const horizontalBars = bar && (odf ? plotProperties.vertical === "true" : attributes(child(barNode, "barDir")).val === "bar");
    const grouping = bar && !odf ? attributes(child(barNode, "grouping")).val : undefined;
    const percentage = odf ? (bar || line) && plotProperties.percentage === "true" : grouping === "percentStacked";
    const stacked = percentage || grouping === "stacked";
    if (!odf && (scatter || line || bar)) {
      const types = children(plotNode).filter(value => String(odfObject(value)?.name).endsWith("Chart"));
      if (bar && (!["col", "bar"].includes(attributes(child(types[0], "barDir")).val ?? "") || !["clustered", "stacked", "percentStacked"].includes(grouping ?? "")))
        throw new Error("Unsupported Calc Cartesian chart type");
      if (line ? types.some(value => odfObject(value)?.name !== "lineChart" || ![undefined, "standard"].includes(attributes(child(value, "grouping")).val))
        : types.length !== 1 || scatter && !["lineMarker", "line", "marker"].includes(attributes(child(types[0], "scatterStyle")).val ?? ""))
        throw new Error("Unsupported Calc Cartesian chart type");
      for (const current of allSeries) {
        if ((scatter ? ["xVal", "yVal"] : ["val"]).some(name => !text(child(child(child(current, name), "numRef"), "f"))))
          throw new Error("Unsupported Calc Cartesian data range");
        if (![undefined, "0", "false"].includes(attributes(child(current, "smooth")).val)
          || descendants(current, "trendline").length || descendants(current, "errBars").length)
          throw new Error("Unsupported Calc Cartesian series style");
      }
      for (const axis of children(plotNode).filter(value => odfObject(value)?.name === "valAx")) {
        if (children(child(axis, "scaling")).some(value => odfObject(value)?.name !== "orientation")
          || attributes(child(child(axis, "scaling"), "orientation")).val === "maxMin")
          throw new Error("Unsupported Calc Cartesian axis scale");
      }
    }
    // Resolve IDs before sorting series: XML order need not match legend order.
    const lineGroups = !odf && line ? children(plotNode).filter(value => odfObject(value)?.name === "lineChart").map(group => {
      const ids = children(group).filter(value => odfObject(value)?.name === "axId").map(value => attributes(value).val);
      const axes = children(plotNode).filter(value => !ids.length || ids.includes(attributes(child(value, "axId")).val));
      const categoryAxis = axes.find(value => odfObject(value)?.name === "catAx")
        ?? axes.find(value => odfObject(value)?.name === "valAx" && ["b", "t"].includes(attributes(child(value, "axPos")).val ?? ""));
      const valueAxis = axes.find(value => odfObject(value)?.name === "valAx" && value !== categoryAxis);
      if (ids.length && (!valueAxis || !categoryAxis)) throw new Error("Missing Calc line chart axis");
      return { series: children(group).filter(value => odfObject(value)?.name === "ser"), valueAxis, categoryAxis };
    }) : [];
    const includeHidden = odf || !(line || bar) ? plotProperties["include-hidden-cells"] === "true" : ["0", "false"].includes(attributes(child(child(xml, "chart"), "plotVisOnly")).val ?? "");
    const blanks = attributes(child(child(xml, "chart"), "dispBlanksAs")).val ?? "gap";
    if (!odf && line && !["gap", "span", "zero"].includes(blanks)) throw new Error("Unsupported Calc line blank handling");
    if (!odf && scatter && !["gap", "span", "zero"].includes(blanks)) throw new Error("Unsupported Calc scatter blank handling");
    if (area && plotProperties.percentage !== "true") throw new Error("Unsupported Calc area chart stacking");
    const data: { series: ImportedValue; numbers: number[]; domain: number[]; label: string }[] = [];
    for (const current of cartesian ? allSeries : [series]) {
      const raw = await values(odf ? attributes(current)["values-cell-range-address"] : text(descendants(child(current, scatter ? "yVal" : "val"), "f")[0]), odf, includeHidden);
      const numbers = raw.map(Number);
      if (numbers.some(n => !Number.isFinite(n))) throw new Error("Invalid Calc chart data");
      if (!odf && line && blanks !== "zero") for (const [index, value] of raw.entries()) if (value === "") numbers[index] = NaN;
      const rawDomain = scatter ? await values(odf ? attributes(child(current, "domain"))["cell-range-address"] : text(descendants(child(current, "xVal"), "f")[0]), odf, includeHidden) : [];
      const domain = rawDomain.map(Number);
      if (scatter && (domain.length !== numbers.length || domain.some(n => !Number.isFinite(n)))) throw new Error("Invalid Calc scatter domain");
      // Keep missing coordinates paired and in place so gaps cannot shift observations.
      if (!odf && scatter && blanks !== "zero") for (const [index, value] of raw.entries()) {
        if (value === "" || rawDomain[index] === "") numbers[index] = domain[index] = NaN;
      }
      if (scatter && attributes(current).class && attributes(current).class !== "chart:scatter") throw new Error("Unsupported Calc chart type");
      if (numbers.length) data.push({ series: current, numbers, domain, label: cartesian ? (odf ? (await values(attributes(current)["label-cell-address"], true, includeHidden, true)).filter(Boolean).join(" ") : child(child(current, "tx"), "strRef") ? (await values(text(child(child(child(current, "tx"), "strRef"), "f")), false, includeHidden, true)).join(" ") : text(child(child(current, "tx"), "v"))) : "" });
    }
    const numbers = data[0]?.numbers ?? [];
    let categorySource = odf && cartesian && !scatter ? plotProperties["series-source"] ?? "columns" : undefined;
    if (!odf && child(child(series, "cat"), "multiLvlStrRef")) {
      const source = cells(text(descendants(child(series, "val"), "f")[0]), false, includeHidden);
      categorySource = source.length > 1 && source[0]!.row === source[source.length - 1]!.row ? "rows" : "columns";
    }
    const categories = await values(odf ? attributes(descendants(xml, "categories")[0])["cell-range-address"] : text(descendants(child(series, "cat"), "f")[0]), odf, includeHidden, true, categorySource);
    const lineCategories = new Map<ImportedValue | undefined, { labels: string[]; count: number }>();
    for (const group of lineGroups) {
      const source = group.series[0];
      let direction: string | undefined;
      if (child(child(source, "cat"), "multiLvlStrRef")) {
        const range = cells(text(descendants(child(source, "val"), "f")[0]), false, includeHidden);
        direction = range.length > 1 && range[0]!.row === range[range.length - 1]!.row ? "rows" : "columns";
      }
      const labels = await values(text(descendants(child(source, "cat"), "f")[0]), false, includeHidden, true, direction);
      const previous = lineCategories.get(group.categoryAxis);
      lineCategories.set(group.categoryAxis, { labels: labels.length ? labels : previous?.labels ?? [],
        count: Math.max(previous?.count ?? 1, labels.length, ...data.filter(item => group.series.includes(item.series)).map(item => item.numbers.length)) });
    }
    const labels = cartesian ? data.map(item => item.label) : categories;
    let style = child(xml, "style");
    // Extended chart style namespaces are unsupported; use their standard fallback.
    if (!odf && !style) for (const alternate of children(xml)) {
      tick();
      if (odfObject(alternate)?.name !== "AlternateContent" || odfObject(alternate)?.namespace !== "http://schemas.openxmlformats.org/markup-compatibility/2006") continue;
      const fallback = children(alternate).find(value => odfObject(value)?.name === "Fallback" && odfObject(value)?.namespace === "http://schemas.openxmlformats.org/markup-compatibility/2006");
      style = children(fallback).find(value => odfObject(value)?.name === "style" && odfObject(value)?.namespace === "http://schemas.openxmlformats.org/drawingml/2006/chart");
      if (style) break;
    }
    const palette = odf ? ["004586", "ff420e", "ffd320", "579d1c", "7e0021", "83caff"] : chartStyleColors(Number(attributes(style).val), cartesian ? data.length : numbers.length, book, tick) ?? ["4472c4", "ed7d31", "a5a5a5", "ffc000", "5b9bd5", "70ad47"];
    const points = children(series).filter(value => odfObject(value)?.name === (odf ? "data-point" : "dPt"));
    const colors = (cartesian ? data : numbers).map((_, index) => {
      const point = cartesian ? data[index]!.series : odf ? points[index] : points.find(point => Number(attributes(child(point, "idx")).val) === index);
      const hex = odf ? attributes(child(styles.get(attributes(point)["style-name"]), "graphic-properties"))[line ? "stroke-color" : "fill-color"] : chartColor(child(line || scatter ? child(child(point, "spPr"), "ln") : child(point, "spPr"), "solidFill"), book, tick);
      const color = (hex ?? palette[index % palette.length]!).split("#").join("");
      return { r: Number.parseInt(color.slice(0, 2), 16) / 255, g: Number.parseInt(color.slice(2, 4), 16) / 255, b: Number.parseInt(color.slice(4, 6), 16) / 255 };
    });
    const regressionLegends: { label: string; color: { r: number; g: number; b: number }; strokeWidth: number }[] = [];
    const scatterProperties = data.map(item => {
      if (!scatter && !line) return {};
      if (odf) return attributes(child(styles.get(attributes(item.series)["style-name"]), "chart-properties"));
      const marker = child(item.series, "marker"), symbol = attributes(child(marker, "symbol")).val ?? (line ? "none" : "circle");
      const mode = attributes(descendants(xml, "scatterStyle")[0]).val;
      if (!["circle", "square", "diamond", "none"].includes(symbol)) throw new Error("Unsupported Calc chart marker");
      const size = Number(attributes(child(marker, "size")).val ?? 5);
      if (!Number.isFinite(size) || size < 2 || size > 72) throw new Error("Invalid Calc chart marker size");
      return { "symbol-type": "named-symbol", "symbol-name": mode === "line" ? "none" : symbol, "symbol-width": `${size}pt`, "symbol-height": `${size}pt` };
    });
    const paints = data.map(item => {
      if (!odf && bar) {
        const shape = child(item.series, "spPr"), fill = child(shape, "blipFill");
        if (!fill) return { fill: child(shape, "noFill") ? "none" : "solid" };
        const blip = child(fill, "blip"), tile = child(fill, "tile"), a = attributes(tile);
        if (!tile || children(fill).some(value => !["blip", "tile", "srcRect"].includes(String(odfObject(value)?.name)))
          || children(blip).length || attributes(blip)["r:link"]
          || Object.values(attributes(child(fill, "srcRect"))).some(value => Number(value) !== 0)
          || Number(attributes(fill).dpi ?? 0) !== 0 || Number(a.tx ?? 0) !== 0 || Number(a.ty ?? 0) !== 0
          || ![undefined, "none"].includes(a.flip)) throw new Error("Unsupported Calc chart bitmap fill");
        const anchor = { tl: "top-left", t: "top", tr: "top-right", l: "left", ctr: "center", r: "right", bl: "bottom-left", b: "bottom", br: "bottom-right" }[a.algn ?? "tl"];
        if (!anchor || ![a.sx ?? "100000", a.sy ?? "100000"].every(value => Number.isSafeInteger(Number(value)) && Number(value) > 0))
          throw new Error("Invalid Calc chart bitmap tile");
        const namespaces = odfObject(odfObject(blip)?.attributeNamespaces);
        const id = Object.entries(attributes(blip)).find(([name]) => name.slice(name.indexOf(":") + 1) === "embed"
          && namespaces?.[name] === "http://schemas.openxmlformats.org/officeDocument/2006/relationships")?.[1];
        if (!id || typeof odfObject(images)?.[id] !== "string") throw new Error("Missing Calc chart bitmap resource");
        return { fill: "bitmap", "fill-image-name": id, "fill-image-ref-point": anchor, sx: a.sx ?? "100000", sy: a.sy ?? "100000" };
      }
      if (odf || !(scatter || line)) return attributes(child(styles.get(attributes(item.series)["style-name"]), "graphic-properties"));
      const stroke = child(child(item.series, "spPr"), "ln");
      if (child(stroke, "prstDash") && attributes(child(stroke, "prstDash")).val !== "solid") throw new Error("Unsupported Calc chart stroke");
      return { stroke: attributes(descendants(xml, "scatterStyle")[0]).val === "marker" || child(stroke, "noFill") ? "none" : "solid",
        "stroke-width": `${Number(attributes(stroke).w ?? 19050) / 12700}pt` };
    });
    const plot = attributes(descendants(xml, odf ? "plot-area" : "plotArea")[0]), legend = descendants(xml, "legend")[0];
    let plotX = odf ? length(plot.x, 8) : 8, plotY = odf ? length(plot.y, 8) : 30;
    let plotWidth = odf ? length(plot.width, width - (legend ? 50 : 16)) : width - 16;
    let plotHeight = odf ? length(plot.height, height - 16) : height - 40;
    const swatchWidth = odf && line ? Math.max(18, ...scatterProperties.map(properties =>
      properties["symbol-type"] === "named-symbol" ? length(properties["symbol-width"], 7) : 0)) : scatter || line ? 18 : 6;
    const legendOffsets: { x: number; y: number }[] = [];
    let legendLeft = 0, legendTop = 0;
    if (legend && !odf && colors.length) {
      const position = attributes(child(legend, "legendPos")).val ?? "r";
      const horizontal = position === "t" || position === "b";
      let legendWidth = 0, rowWidth = 0, row = 0;
      for (const [index] of colors.entries()) {
        tick();
        const entryWidth = swatchWidth + 3 + measureStandard14TextWidth(labels[index] || String(index + 1), "Helvetica", 8);
        if (horizontal && rowWidth && rowWidth + entryWidth > width - 16) { row++; rowWidth = 0; }
        legendOffsets.push({ x: horizontal ? rowWidth : 0, y: (horizontal ? row : index) * 12 });
        legendWidth = Math.max(legendWidth, rowWidth + entryWidth);
        if (horizontal) rowWidth += entryWidth + 12;
      }
      const legendHeight = (horizontal ? row + 1 : colors.length) * 12;
      legendLeft = horizontal ? (width - legendWidth) / 2 : position === "l" ? 8 : width - legendWidth - 8;
      legendTop = position === "b" ? height - legendHeight - 8 : position === "t" || position === "tr" ? plotY
        : plotY + (plotHeight - legendHeight) / 2;
      if (!["1", "true"].includes(attributes(child(legend, "overlay")).val ?? "")) {
        if (horizontal) {
          plotHeight -= legendHeight + 8;
          if (position === "t") plotY += legendHeight + 8;
        } else {
          plotWidth -= legendWidth + 8;
          if (position === "l") plotX += legendWidth + 8;
        }
      }
    }
    const document = PdfDocument.create(), page = document.addPage([width, height]);
    function drawMarker(x: number, y: number, properties: Record<string, string>, color: { r: number; g: number; b: number }) {
      if (properties["symbol-type"] !== "named-symbol" || properties["symbol-name"] === "none") return;
      const width = length(properties["symbol-width"], 7), height = length(properties["symbol-height"], 7);
      if (properties["symbol-name"] === "circle") {
        const segments: PdfPathSegment[] = Array.from({ length: 32 }, (_, i) => ({ kind: i ? "line" : "move",
          x: x + Math.cos(i * Math.PI / 16) * width / 2, y: y + Math.sin(i * Math.PI / 16) * height / 2 }));
        segments.push({ kind: "close" });
        page.drawPath(segments, { fill: color });
      } else if (properties["symbol-name"] === "diamond") {
        page.drawPath([{ kind: "move", x, y: y + height / 2 }, { kind: "line", x: x + width / 2, y },
          { kind: "line", x, y: y - height / 2 }, { kind: "line", x: x - width / 2, y }, { kind: "close" }], { fill: color });
      } else if (properties["symbol-name"] === "arrow-down" || properties["symbol-name"] === "arrow-up") {
        const direction = properties["symbol-name"] === "arrow-up" ? 1 : -1;
        page.drawPath([{ kind: "move", x, y: y + direction * height / 2 },
          { kind: "line", x: x + width / 2, y: y - direction * height / 2 },
          { kind: "line", x: x - width / 2, y: y - direction * height / 2 }, { kind: "close" }], { fill: color });
      } else if (properties["symbol-name"] === "asterisk") {
        // Six arms with the same proportions as Calc's named asterisk (256-unit square).
        const innerY = 10 * Math.sqrt(3), outerY = 108 / Math.sqrt(3);
        const points = [[-10, -128], [-10, -innerY], [-118, -innerY - outerY], [-128, -outerY], [-20, 0],
          [-128, outerY], [-118, innerY + outerY], [-10, innerY], [-10, 128], [10, 128], [10, innerY],
          [118, innerY + outerY], [128, outerY], [20, 0], [128, -outerY], [118, -innerY - outerY], [10, -innerY], [10, -128]];
        const segments: PdfPathSegment[] = points.map(([dx, dy], i) => ({ kind: i ? "line" : "move", x: x + dx! * width / 256, y: y + dy! * height / 256 }));
        segments.push({ kind: "close" });
        page.drawPath(segments, { fill: color });
      } else page.drawRect({ x: x - width / 2, y: y - height / 2, width, height, fill: color });
    }
    function rgb(hex: string) {
      if (hex.length !== 7 || hex[0] !== "#" || !Array.from(hex.slice(1)).every(c => "0123456789abcdefABCDEF".includes(c)))
        throw new Error("Invalid Calc chart fill color");
      return { r: Number.parseInt(hex.slice(1, 3), 16) / 255, g: Number.parseInt(hex.slice(3, 5), 16) / 255, b: Number.parseInt(hex.slice(5, 7), 16) / 255 };
    }
    const bitmapImages = new Map<string, ReturnType<PdfDocument["embedPng"]>>();
    let bitmapPixels = 0, bitmapTiles = 0;
    function admitBitmap(pixels: number) {
      // Bound decoded allocations even when the host leaves workbook work unlimited.
      bitmapPixels += pixels;
      if (!Number.isSafeInteger(bitmapPixels) || bitmapPixels > 16 * 1024 * 1024)
        throw new Error("Calc chart bitmap pixel limit exceeded");
      tick(pixels * 8);
    }
    function drawFill(x: number, y: number, width: number, height: number, paint: Record<string, string>, color: { r: number; g: number; b: number }, polygon?: { x: number; y: number }[]) {
      if (paint.fill === "none" || width === 0 || height === 0) return;
      if (paint.fill !== undefined && !["solid", "gradient", "hatch", "bitmap"].includes(paint.fill)) throw new Error("Unsupported Calc chart fill");
      if (!polygon && paint.fill !== "gradient" && paint.fill !== "hatch" && paint.fill !== "bitmap" && paint.opacity === undefined) {
        page.drawRect({ x, y, width, height, fill: color });
        return;
      }
      const percent = (value: string | undefined, fallback: number) => {
        const n = value === undefined ? fallback : value.endsWith("%") ? Number(value.slice(0, -1)) / 100 : NaN;
        if (!(n >= 0 && n <= 1)) throw new Error("Invalid Calc chart fill percentage");
        return n;
      };
      const resources = page.getResourcesDict(), numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
      const key = `ChartFill${shadingResources.entries.length}`;
      // Each rectangle needs its own gradient coordinates; preserve existing page resources.
      const resourceName = `ChartAlpha${alphaResources.entries.length}`;
      dictSet(alphaResources, resourceName, cosDict({ ca: cosNumber(percent(paint.opacity, 1)), CA: cosNumber(percent(paint.opacity, 1)) }));
      dictSet(resources, "ExtGState", alphaResources);
      let operation = `${color.r} ${color.g} ${color.b} rg ${x} ${y} ${width} ${height} re f`;
      if (paint.fill === "gradient") {
        const a = gradients.get(paint["fill-gradient-name"] ?? "");
        if (!a || a.style !== "linear") throw new Error("Unsupported Calc chart gradient");
        const angle = Number(a.angle ?? 0) * Math.PI / 1800;
        if (!Number.isFinite(angle)) throw new Error("Invalid Calc chart gradient angle");
        const dx = Math.sin(angle), dy = -Math.cos(angle), span = Math.abs(dx) * width + Math.abs(dy) * height;
        const cx = x + width / 2, cy = y + height / 2, border = percent(a.border, 0);
        const rgb = (hex: string, intensity: number) => {
          if (hex.length !== 7 || hex[0] !== "#" || !Array.from(hex.slice(1)).every(c => "0123456789abcdefABCDEF".includes(c))) throw new Error("Invalid Calc chart gradient color");
          return numbers([1, 3, 5].map(i => Number.parseInt(hex.slice(i, i + 2), 16) / 255 * intensity));
        };
        dictSet(shadingResources, key, cosDict({ ShadingType: cosNumber(2), ColorSpace: cosName("DeviceRGB"),
          Coords: numbers([cx + dx * span * (border - 0.5), cy + dy * span * (border - 0.5), cx + dx * span / 2, cy + dy * span / 2]),
          Function: cosDict({ FunctionType: cosNumber(2), Domain: numbers([0, 1]), N: cosNumber(1),
            C0: rgb(a["start-color"] ?? "#000000", percent(a["start-intensity"], 1)),
            C1: rgb(a["end-color"] ?? "#ffffff", percent(a["end-intensity"], 1)) }),
          Extend: cosArray([{ kind: "boolean", value: true }, { kind: "boolean", value: true }]) }));
        dictSet(resources, "Shading", shadingResources);
        operation = `${x} ${y} ${width} ${height} re W n /${key} sh`;
      }
      if (paint.fill === "hatch") {
        const a = hatches.get(paint["fill-hatch-name"] ?? "");
        if (!a || (a.style !== "single" && a.style !== "double")) throw new Error("Unsupported Calc chart hatch");
        const spacing = length(a.distance), angle = Number(a.rotation ?? 0) * Math.PI / 1800;
        if (!(spacing > 0) || !Number.isFinite(angle)) throw new Error("Invalid Calc chart hatch geometry");
        const stroke = rgb(a.color ?? "#000000");
        const radius = Math.hypot(width, height) / 2, count = Math.ceil(radius / spacing);
        const families = a.style === "double" ? 2 : 1;
        tick((count * 2 + 1) * families);
        // Space lines along their normal, then clip them to the chart rectangle.
        const lines: string[] = [];
        for (let family = 0; family < families; family++) {
          const direction = angle + family * Math.PI / 2, dx = Math.cos(direction), dy = Math.sin(direction);
          for (let index = -count; index <= count; index++) {
            tick();
            const cx = x + width / 2 - dy * index * spacing, cy = y + height / 2 + dx * index * spacing;
            lines.push(`${cx - dx * radius} ${cy - dy * radius} m ${cx + dx * radius} ${cy + dy * radius} l`);
          }
        }
        operation = `${paint["fill-hatch-solid"] === "true" ? operation : ""} ${x} ${y} ${width} ${height} re W n ${stroke.r} ${stroke.g} ${stroke.b} RG 0.5 w ${lines.join(" ")} S`;
      }
      if (paint.fill === "bitmap") {
        let hex = odfObject(images)?.[paint["fill-image-name"] ?? ""];
        if (odf) {
          const definition = bitmaps.get(paint["fill-image-name"] ?? "");
          const href = definition?.href;
          if (!href || !base) throw new Error("Missing Calc chart bitmap definition");
          const decoded = decodeURIComponent(href);
          if (decoded.includes(":") || decoded.includes("\\") || decoded.startsWith("/")) throw new Error("Unsupported Calc chart bitmap URI");
          const parts = base.split("/").filter(Boolean);
          for (const part of decoded.split("/")) {
            if (part === "..") {
              if (!parts.length) throw new Error("Invalid Calc chart bitmap path");
              parts.pop();
            } else if (part && part !== ".") parts.push(part);
          }
          const resource = odfObject(book.unsupportedRecords?.find(record => record.kind === "embedded-resource" && odfObject(record.data)?.path === parts.join("/"))?.data);
          if (resource?.encoding !== "hex" || typeof resource.bytes !== "string") throw new Error("Missing Calc chart bitmap resource");
          hex = resource.bytes;
        }
        if (typeof hex !== "string") throw new Error("Missing Calc chart bitmap resource");
        let image = bitmapImages.get(paint["fill-image-name"]!);
        if (!image) {
          tick(hex.length);
          const bytes = Uint8Array.from({ length: hex.length / 2 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
          if (bytes[0] === 137 && bytes.length >= 24) {
            const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
            admitBitmap(view.getUint32(16) * view.getUint32(20));
          }
          image = bytes[0] === 137 ? document.embedPng(bytes) : bytes[0] === 255 ? document.embedJpg(bytes) : undefined;
          if (!image) throw new Error("Unsupported Calc chart bitmap format");
          if (bytes[0] === 255) admitBitmap(image.width * image.height);
          bitmapImages.set(paint["fill-image-name"]!, image);
        }
        const repeat = paint.repeat ?? "repeat";
        if (!["repeat", "stretch", "no-repeat"].includes(repeat)) throw new Error("Unsupported Calc chart bitmap repeat");
        for (const name of ["fill-image-ref-point-x", "fill-image-ref-point-y", "tile-repeat-offset"]) {
          if (paint[name] !== undefined && paint[name] !== "0%") throw new Error("Unsupported Calc chart bitmap offset");
        }
        const size = (value: string | undefined, natural: number, extent: number) => {
          const result = value?.endsWith("%") ? Number(value.slice(0, -1)) * extent / 100 : length(value, natural);
          if (!Number.isFinite(result) || result < 0) throw new Error("Invalid Calc chart bitmap size");
          return result || natural;
        };
        const tileWidth = repeat === "stretch" ? width : size(paint["fill-image-width"], image.width * 0.75 * Number(paint.sx ?? 100000) / 100000, width);
        const tileHeight = repeat === "stretch" ? height : size(paint["fill-image-height"], image.height * 0.75 * Number(paint.sy ?? 100000) / 100000, height);
        if (repeat === "repeat") {
          const tiles = (Math.ceil(width / tileWidth) + 1) * (Math.ceil(height / tileHeight) + 1);
          bitmapTiles += tiles;
          if (!Number.isSafeInteger(bitmapTiles) || bitmapTiles > 1000000) throw new Error("Calc chart bitmap tile limit exceeded");
          tick(tiles);
        }
        const anchors = ["top-left", "top", "top-right", "left", "center", "right", "bottom-left", "bottom", "bottom-right"];
        const anchor = anchors.indexOf(paint["fill-image-ref-point"] ?? "center");
        if (anchor < 0) throw new Error("Unsupported Calc chart bitmap anchor");
        const originX = x + (width - tileWidth) * (anchor % 3) / 2;
        const originY = y + (height - tileHeight) * (1 - Math.floor(anchor / 3) / 2);
        const bitmapKey = `ChartBitmap${patternResources.entries.length}`;
        dictSet(patternResources, bitmapKey, document.cos.allocateObject(cosStream(cosDict({
          Type: cosName("Pattern"), PatternType: cosNumber(1), PaintType: cosNumber(1), TilingType: cosNumber(1),
          BBox: numbers([0, 0, tileWidth, tileHeight]), XStep: cosNumber(repeat === "repeat" ? tileWidth : Math.max(width, tileWidth) + width),
          YStep: cosNumber(repeat === "repeat" ? tileHeight : Math.max(height, tileHeight) + height),
          Matrix: numbers([1, 0, 0, 1, originX, originY]), Resources: cosDict({ XObject: cosDict({ Bitmap: image.xobjectRef }) })
        }), new TextEncoder().encode(`q ${tileWidth} 0 0 ${tileHeight} 0 0 cm /Bitmap Do Q`))));
        dictSet(resources, "Pattern", patternResources);
        operation = `/Pattern cs /${bitmapKey} scn ${x} ${y} ${width} ${height} re f`;
      }
      const clip = polygon ? polygon.map((point, index) => `${point.x} ${point.y} ${index ? "l" : "m"}`).join(" ") + " h W n" : "";
      const existing = page.getRawContentStream(), drawing = new TextEncoder().encode(`\nq ${clip} /${resourceName} gs ${operation} Q\n`);
      const content = new Uint8Array(existing.length + drawing.length);
      content.set(existing); content.set(drawing, existing.length);
      page.setRawContentStream(content);
    }
    const alphaResources = cosDict({}), shadingResources = cosDict({}), patternResources = cosDict({});
    page.drawRect({ x: 0, y: 0, width, height, fill: { r: 1, g: 1, b: 1 } });
    if (odf) {
      const paint = attributes(child(styles.get(attributes(xml)["style-name"]), "graphic-properties"));
      if (paint.fill !== undefined) {
        if (!["none", "solid", "gradient", "hatch"].includes(paint.fill)) throw new Error("Unsupported Calc chart background fill");
        drawFill(0, 0, width, height, paint, rgb(paint["fill-color"] ?? "#ffffff"));
      }
    } else {
      const shape = child(xml, "spPr"), solid = chartColor(child(shape, "solidFill"), book, tick);
      if (solid) page.drawRect({ x: 0, y: 0, width, height, fill: rgb(`#${solid}`) });
      const gradient = child(shape, "gradFill");
      if (gradient) {
        const linear = child(gradient, "lin");
        if (!linear) throw new Error("Unsupported Calc chart background gradient");
        const angle = Number(attributes(linear).ang ?? 0) * Math.PI / 10800000;
        if (!Number.isFinite(angle)) throw new Error("Invalid Calc chart gradient angle");
        const stops = children(child(gradient, "gsLst")).map(stop => {
          tick();
          const position = Number(attributes(stop).pos) / 100000, color = chartColor(stop, book, tick);
          if (!(position >= 0 && position <= 1) || !color) throw new Error("Invalid Calc chart gradient stop");
          return { position, color: rgb(`#${color}`) };
        });
        if (stops.length < 2 || stops.some((stop, i) => i > 0 && stop.position <= stops[i - 1]!.position))
          throw new Error("Unsupported Calc chart gradient stops");
        const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
        // DrawingML angles run clockwise from the right; PDF y runs upwards.
        let dx = Math.cos(angle), dy = -Math.sin(angle);
        if (["1", "true"].includes(attributes(linear).scaled ?? "1")) {
          dx *= width; dy *= height;
          const magnitude = Math.hypot(dx, dy);
          dx /= magnitude; dy /= magnitude;
        }
        const span = Math.abs(dx) * width + Math.abs(dy) * height;
        const first = stops[0]!, last = stops[stops.length - 1]!;
        const functions = stops.slice(1).map((stop, i) => cosDict({
          FunctionType: cosNumber(2), Domain: numbers([0, 1]), N: cosNumber(1),
          C0: numbers(Object.values(stops[i]!.color)), C1: numbers(Object.values(stop.color))
        }));
        dictSet(shadingResources, "ChartBackground", cosDict({ ShadingType: cosNumber(2), ColorSpace: cosName("DeviceRGB"),
          Coords: numbers([width / 2 + dx * span * (first.position - 0.5), height / 2 + dy * span * (first.position - 0.5),
            width / 2 + dx * span * (last.position - 0.5), height / 2 + dy * span * (last.position - 0.5)]),
          Function: functions.length === 1 ? functions[0]! : cosDict({ FunctionType: cosNumber(3), Domain: numbers([0, 1]),
            Functions: cosArray(functions), Bounds: numbers(stops.slice(1, -1).map(stop => (stop.position - first.position) / (last.position - first.position))),
            Encode: numbers(functions.flatMap(() => [0, 1])) }),
          Extend: cosArray([{ kind: "boolean", value: true }, { kind: "boolean", value: true }]) }));
        dictSet(page.getResourcesDict(), "Shading", shadingResources);
        const existing = page.getRawContentStream(), drawing = new TextEncoder().encode(`\nq 0 0 ${width} ${height} re W n /ChartBackground sh Q\n`);
        const content = new Uint8Array(existing.length + drawing.length);
        content.set(existing); content.set(drawing, existing.length);
        page.setRawContentStream(content);
      }
    }
    function textColor(value: ImportedValue | undefined) {
      if (odf) return undefined;
      const properties = child(child(child(child(value, "txPr"), "p"), "pPr"), "defRPr");
      const color = chartColor(child(properties, "solidFill"), book, tick);
      return color ? rgb(`#${color}`) : undefined;
    }
    const titleNode = child(odf ? xml : child(xml, "chart"), "title");
    const titleReference = !odf && child(child(titleNode, "tx"), "strRef");
    const automaticTitle = titleNode && !["1", "true"].includes(attributes(child(child(xml, "chart"), "autoTitleDeleted")).val ?? "")
      ? (allSeries.length === 1 ? data[0]?.label : "") || "Chart Title" : "";
    const title = titleReference ? (await values(text(child(titleReference, "f")), false, true, true)).join(" ")
      : odf ? text(titleNode) : descendants(child(titleNode, "tx"), "t").map(text).join("") || automaticTitle;
    if (title) page.drawText(title, { x: width / 2 - title.length * 3.5, y: height - 18, size: 14, color: textColor(titleNode) });
    // Feed retained chart styles to the same ODF number-format reader as cells.
    function styleXml(value: ImportedValue): XmlElement {
      tick();
      const source = odfObject(value)!;
      return { kind: "element", name: String(source.name), localName: String(source.name), namespace: String(source.namespace),
        text: String(source.text ?? ""), children: children(value).map(styleXml), content: [], namespaces: new Map(),
        attributes: (Array.isArray(source.attributes) ? source.attributes : []).map(value => {
          const a = odfObject(value)!;
          return { name: String(a.name), localName: String(a.name), namespace: String(a.namespace), value: String(a.value) };
        }) };
    }
    const formats = readOdfStyles((scatter || odf && (bar || line) ? [definitions, sourceDocument] : []).filter((value): value is ImportedValue => value !== undefined)
      .map(value => styleXml({ ...odfObject(value), children: children(value).filter(value => ["styles", "automatic-styles"].includes(String(odfObject(value)?.name))) })), tick);
    const axes = children(plotNode).filter(value => odfObject(value)?.name === "axis");
    const formatting = context.formatting ?? createFormattingCapability();
    function axisFormat(dimension: "x" | "y") {
      const axis = axes.find(value => attributes(value).dimension === dimension);
      const style = styles.get(attributes(axis)["style-name"]), properties = attributes(child(style, "chart-properties"));
      const reference = dimension === "x" ? attributes(child(series, "domain"))["cell-range-address"] : attributes(series)["values-cell-range-address"];
      return properties["link-data-style-to-source"] === "true" ? cells(reference, true, includeHidden).find(({ cell }) => cell?.format)?.cell?.format ?? "General"
        : formats.resolve(attributes(axis)["style-name"], "chart")?.format ?? "General";
    }
    if (scatter) {
      const region = attributes(child(plotNode, "coordinate-region"));
      const left = length(region.x, plotX + 35), bottom = height - length(region.y, plotY + 8) - length(region.height, plotHeight - 38);
      const right = left + length(region.width, plotWidth - 43), top = height - length(region.y, plotY + 8);
      if (!(right > left && top > bottom)) throw new Error("Invalid Calc scatter plot area");
      async function scale(dimension: "x" | "y", start: number, end: number) {
        const axis = odf ? axes.find(value => attributes(value).dimension === dimension)
          : children(plotNode).find(value => odfObject(value)?.name === "valAx"
            && (dimension === "x" ? ["b", "t"] : ["l", "r"]).includes(attributes(child(value, "axPos")).val ?? ""));
        const color = textColor(axis);
        const style = styles.get(attributes(axis)["style-name"]), properties = attributes(child(style, "chart-properties"));
        const size = length(attributes(child(style, "text-properties"))["font-size"], 8);
        if (properties.logarithmic === "true") throw new Error("Unsupported Calc scatter logarithmic axis");
        let minimum = Infinity, maximum = -Infinity;
        for (const item of data) for (const value of dimension === "x" ? item.domain : item.numbers) {
          tick(); if (!Number.isFinite(value)) continue;
          minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
        }
        if (!Number.isFinite(minimum)) { minimum = 0; maximum = 1; }
        const padding = (maximum - minimum || Math.abs(maximum) || 1) * 0.1;
        minimum = dimension === "y" && minimum >= 0 ? 0 : minimum - padding;
        maximum = dimension === "y" && maximum <= 0 ? 0 : maximum + padding;
        const step = 10 ** Math.floor(Math.log10((maximum - minimum) / 5));
        const spacing = [1, 2, 5, 10].find(n => n * step >= (maximum - minimum) / 5)! * step;
        minimum = Math.floor(minimum / spacing) * spacing; maximum = Math.ceil(maximum / spacing) * spacing;
        const position = (value: number) => start + (value - minimum) / (maximum - minimum) * (end - start);
        const format = axisFormat(dimension);
        const count = Math.round((maximum - minimum) / spacing);
        if (!Number.isFinite(count) || count > 100 || !(maximum > minimum)) throw new Error("Invalid Calc scatter axis scale");
        for (let index = 0; index <= count; index++) {
          tick();
          const value = minimum + index * spacing;
          const at = position(value), label = await formatting.format({ kind: "number", value: Number(value.toPrecision(12)) }, format, context, { dateSystem: book.dateSystem ?? "1900" });
          const labelWidth = measureStandard14TextWidth(label, "Helvetica", size);
          if (dimension === "y") {
            page.drawLine({ x1: left, y1: at, x2: right, y2: at, stroke: { r: 0.7, g: 0.7, b: 0.7 }, strokeWidth: 0.4 });
            page.drawText(label, { x: left - labelWidth - 5, y: at - size * 0.3, size, color });
          } else {
            if (!odf && children(plotNode).some(axis => attributes(child(axis, "axPos")).val === "b" && child(axis, "majorGridlines")))
              page.drawLine({ x1: at, y1: bottom, x2: at, y2: top, stroke: { r: 0.7, g: 0.7, b: 0.7 }, strokeWidth: 0.4 });
            page.drawText(label, { x: at - labelWidth / 2, y: bottom - size - 5, size, color });
          }
        }
        return position;
      }
      const horizontal = await scale("x", left, right), vertical = await scale("y", bottom, top);
      page.drawRect({ x: left, y: bottom, width: right - left, height: top - bottom, stroke: { r: 0.7, g: 0.7, b: 0.7 }, strokeWidth: 0.5 });
      for (const [index, item] of data.entries()) {
        const properties = scatterProperties[index]!;
        const paint = paints[index]!;
        if (properties["symbol-type"] !== "named-symbol" || !["square", "asterisk", "circle", "none"].includes(properties["symbol-name"] ?? "") || !["none", "solid"].includes(paint.stroke ?? "solid"))
          throw new Error("Unsupported Calc scatter series style");
        if (paint.stroke !== "none") {
          const segments: PdfPathSegment[] = [];
          let connected = false;
          for (const [i, value] of item.numbers.entries()) {
            tick();
            if (!Number.isFinite(value)) { if (blanks !== "span") connected = false; continue; }
            segments.push({ kind: connected ? "line" : "move", x: horizontal(item.domain[i]!), y: vertical(value) });
            connected = true;
          }
          if (segments.length) page.drawPath(segments, { stroke: paint["stroke-color"] ? rgb(paint["stroke-color"]) : colors[index]!,
            strokeWidth: length(paint["stroke-width"], 1.5) });
        }
        for (const curve of children(item.series).filter(value => odfObject(value)?.name === "regression-curve")) {
          tick();
          const style = styles.get(attributes(curve)["style-name"]);
          const properties = attributes(child(style, "chart-properties")), paint = attributes(child(style, "graphic-properties"));
          if (!["solid", "none"].includes(paint.stroke ?? "solid")) throw new Error("Unsupported Calc regression stroke");
          const fit = calcRegression(item.domain, item.numbers, properties, tick);
          const color = paint["stroke-color"] ? rgb(paint["stroke-color"]) : colors[index]!, strokeWidth = length(paint["stroke-width"], 1.5);
          if (paint.stroke !== "none") {
            // Clip extrapolated curves to the stored coordinate region.
            page.drawPath(fit.points.map((point, i) => ({ kind: i ? "line" : "move", x: horizontal(point.x), y: vertical(point.y) })), { stroke: color, strokeWidth });
            const content = page.getContentAst(), drawing = content.pop()!;
            content.push({ kind: "graphics-group", ops: [
              { kind: "path-op", segments: [{ kind: "rect", x: left, y: bottom, width: right - left, height: top - bottom }], paint: "n", clip: "W" }, drawing
            ] });
            page.setContentAst(content);
          }
          regressionLegends.push({ label: properties["regression-name"] || properties["regression-type"]!, color, strokeWidth: paint.stroke === "none" ? 0 : strokeWidth });
          const equation = attributes(child(curve, "equation")), equationStyle = styles.get(equation["style-name"]);
          const format = formats.resolveFormat(attributes(equationStyle)["data-style-name"] ?? "") ?? "General";
          const size = length(attributes(child(equationStyle, "text-properties"))["font-size"], 10);
          const labels: string[] = [];
          if (equation["display-equation"] === "true" && fit.coefficients) {
            let expression = "";
            for (let power = fit.coefficients.length - 1; power >= 0; power--) {
              const coefficient = fit.coefficients[power]!;
              const sign = coefficient < 0 ? (expression ? " - " : "-") : (expression ? " + " : "");
              expression += sign + await formatting.format({ kind: "number", value: Math.abs(coefficient) }, format, context, { dateSystem: book.dateSystem ?? "1900" }) + (power ? `x${power > 1 ? `^${power}` : ""}` : "");
            }
            labels.push(`f(x) = ${expression}`);
          }
          if (equation["display-r-square"] === "true" && fit.rSquared !== undefined) labels.push(`R^2 = ${await formatting.format({ kind: "number", value: fit.rSquared }, format, context, { dateSystem: book.dateSystem ?? "1900" })}`);
          for (const [row, label] of labels.entries()) page.drawText(label, {
            x: length(equation.x, left), y: height - length(equation.y, height - top) - size * (1 + row * 1.2), size
          });
        }
        for (const [i, value] of item.numbers.entries()) {
          tick();
          if (!Number.isFinite(value)) continue;
          drawMarker(horizontal(item.domain[i]!), vertical(value), properties, colors[index]!);
        }
      }
    } else if (area) {
      const region = attributes(child(plotNode, "coordinate-region"));
      const left = length(region.x, plotX + 35), top = height - length(region.y, plotY + 8);
      const right = left + length(region.width, plotWidth - 43), bottom = top - length(region.height, plotHeight - 38);
      if (!(right > left && top > bottom)) throw new Error("Invalid Calc area plot region");
      const count = Math.max(...data.map(item => item.numbers.length), 0);
      const totals = Array<number>(count).fill(0), cumulative = Array<number>(count).fill(0);
      for (const item of data) {
        if (attributes(item.series).class && attributes(item.series).class !== "chart:area") throw new Error("Unsupported Calc chart type");
        for (const [index, value] of item.numbers.entries()) {
          tick();
          if (value < 0) throw new Error("Unsupported negative Calc percentage area value");
          totals[index]! += value;
          if (!Number.isFinite(totals[index])) throw new Error("Invalid Calc area total");
        }
      }
      const horizontal = (index: number) => left + (count > 1 ? index / (count - 1) : 0.5) * (right - left);
      const vertical = (value: number, index: number) => bottom + (totals[index] ? value / totals[index]! : 0) * (top - bottom);
      for (const [index, item] of data.entries()) {
        const lower = cumulative.map((value, i) => ({ x: horizontal(i), y: vertical(value, i) }));
        const upper = cumulative.map((value, i) => {
          tick(); cumulative[i] = value + (item.numbers[i] ?? 0);
          return { x: horizontal(i), y: vertical(cumulative[i]!, i) };
        });
        const polygon = [...upper, ...lower.reverse()];
        let low = top, high = bottom;
        for (const point of polygon) { tick(); low = Math.min(low, point.y); high = Math.max(high, point.y); }
        if (high > low) drawFill(left, low, right - left, high - low, paints[index] ?? {}, colors[index]!, polygon);
      }
      for (let percent = 0; percent <= 100; percent += 20) {
        tick(); const at = bottom + percent / 100 * (top - bottom), label = `${percent}%`;
        page.drawLine({ x1: left, y1: at, x2: right, y2: at, stroke: { r: 0.5, g: 0.5, b: 0.5 }, strokeWidth: 0.4 });
        page.drawText(label, { x: left - measureStandard14TextWidth(label, "Helvetica", 8) - 5, y: at - 3, size: 8 });
      }
      page.drawLine({ x1: left, y1: bottom, x2: left, y2: top, strokeWidth: 0.5 });
      for (let index = 0; index < count; index++) {
        tick(); const label = categories[index] ?? String(index + 1);
        page.drawText(label, { x: horizontal(index) - measureStandard14TextWidth(label, "Helvetica", 8) / 2, y: bottom - 14, size: 8 });
      }
    } else if (cartesian) {
      let left = plotX + 35;
      const bottom = height - plotY - plotHeight + 30;
      let right = plotX + plotWidth - 8;
      const top = height - plotY - 8;
      const count = Math.max(categories.length, ...data.map(item => item.numbers.length), 1);
      const positive = Array<number>(count).fill(0), negative = Array<number>(count).fill(0);
      const totals = Array<number>(count).fill(0);
      if (percentage) for (const item of data) for (const [i, value] of item.numbers.entries()) {
        tick(); totals[i]! += Math.abs(value);
        if (!Number.isFinite(totals[i])) throw new Error("Invalid Calc bar total");
      }
      const ranges = bar || percentage ? data.map(item => item.numbers.map((value, i) => {
        tick();
        const amount = percentage ? (totals[i] ? value / totals[i]! : 0) : value;
        const cumulative = amount < 0 ? negative : positive;
        const start = stacked ? cumulative[i]! : 0, end = start + amount;
        if (stacked) cumulative[i] = end;
        if (!Number.isFinite(end)) throw new Error("Invalid Calc bar total");
        return { start, end };
      })) : [];
      const valueAxes = lineGroups.length ? [...new Set(lineGroups.map(group => group.valueAxis))]
        : [odf ? children(plotNode).find(value => odfObject(value)?.name === "axis" && attributes(value).dimension === "y") : child(plotNode, "valAx")];
      const scales = [];
      for (const valueAxis of valueAxes) {
        const axisData = lineGroups.length ? data.filter(item => lineGroups.some(group => group.valueAxis === valueAxis && group.series.includes(item.series))) : data;
        const onRight = attributes(child(valueAxis, "axPos")).val === "r";
        let minimum = Infinity, maximum = -Infinity;
        for (const item of stacked ? ranges.map(series => ({ numbers: series.flatMap(({ start, end }) => [start, end]) })) : axisData) for (const value of item.numbers) { tick(); if (!Number.isFinite(value)) continue; minimum = Math.min(minimum, value); maximum = Math.max(maximum, value); }
        if (!Number.isFinite(minimum)) { minimum = 0; maximum = 1; }
        const padding = (maximum - minimum || Math.abs(maximum) || 1) * 0.1;
        minimum = (bar || percentage || lineGroups.length > 0) && minimum >= 0 ? 0 : minimum - padding; maximum = (bar || percentage || lineGroups.length > 0) && maximum <= 0 ? 0 : maximum + padding;
        if (minimum === maximum) maximum = minimum + 1;
        const intervals = lineGroups.length ? 9 : 5;
        const step = 10 ** Math.floor(Math.log10((maximum - minimum) / intervals));
        const spacing = [1, 2, 5, 10].find(n => n * step >= (maximum - minimum) / intervals)! * step;
        minimum = Math.floor(minimum / spacing) * spacing; maximum = Math.ceil(maximum / spacing) * spacing;
        if (percentage) { minimum = minimum < 0 ? -1 : 0; maximum = maximum > 0 ? 1 : 0; }
        const valuePosition = (value: number) => horizontalBars
          ? left + (value - minimum) / (maximum - minimum) * (right - left)
          : bottom + (value - minimum) / (maximum - minimum) * (top - bottom);
        const axisStyle = styles.get(attributes(valueAxis)["style-name"]);
        const axisProperties = attributes(child(axisStyle, "chart-properties"));
        const numberFormat = attributes(child(valueAxis, "numFmt"));
        const linked = odf ? axisProperties["link-data-style-to-source"] === "true" : ["1", "true"].includes(numberFormat.sourceLinked ?? "");
        const explicitFormat = odf ? formats.resolve(attributes(valueAxis)["style-name"], "chart")?.format : numberFormat.formatCode;
        const reference = odf ? attributes(axisData[0]?.series)["values-cell-range-address"] : text(child(child(child(axisData[0]?.series, "val"), "numRef"), "f"));
        // Normalized percentage axes use their own format, not the source cells' units.
        const format = (linked && !percentage ? cells(reference, odf, includeHidden).find(({ cell }) => cell?.format)?.cell?.format : undefined)
          ?? explicitFormat ?? (percentage ? "0%" : "General");
        const ticks = [];
        for (let value = minimum; value <= maximum; value += percentage ? 0.2 : spacing) {
          tick();
          const label = await formatting.format({ kind: "number", value: Number(value.toPrecision(8)) }, format, context, { dateSystem: book.dateSystem ?? "1900" });
          const width = measureStandard14TextWidth(label, "Helvetica", 8);
          ticks.push({ value, label, width });
          if (!horizontalBars && !onRight) left = Math.max(left, plotX + width + 5);
        }
        if (onRight) right -= Math.max(0, ...ticks.map(tick => tick.width)) + 5;
        const majorGrid = odf ? children(valueAxis).find(value => odfObject(value)?.name === "grid" && attributes(value).class === "major") : undefined;
        const gridColor = attributes(child(styles.get(attributes(majorGrid)["style-name"]), "graphic-properties"))["stroke-color"];
        scales.push({ valueAxis, axisData, onRight, ticks, valuePosition, color: textColor(valueAxis), showGrid: odf ? !!majorGrid : !onRight || !!child(valueAxis, "majorGridlines"), gridStroke: gridColor ? rgb(gridColor) : majorGrid ? { r: 0, g: 0, b: 0 } : { r: 0.8, g: 0.8, b: 0.8 } });
      }
      const valuePosition = scales[0]!.valuePosition;
      if (horizontalBars) for (const label of categories) {
        tick(); left = Math.max(left, plotX + measureStandard14TextWidth(label, "Helvetica", 8) + 5);
      }
      if (!odf && (line || bar)) {
        const titles = [];
        for (const axis of children(plotNode).filter(value => ["catAx", "valAx"].includes(String(odfObject(value)?.name))
          && (!lineGroups.length || lineGroups.some(group => group.valueAxis === value || group.categoryAxis === value)))) {
          const title = child(axis, "title"), reference = child(child(title, "tx"), "strRef");
          const label = reference ? (await values(text(child(reference, "f")), false, true, true)).join(" ") : descendants(child(title, "tx"), "t").map(text).join("");
          if (label) titles.push({ label, color: textColor(title), onRight: attributes(child(axis, "axPos")).val === "r", vertical: odfObject(axis)?.name === (horizontalBars ? "catAx" : "valAx") });
        }
        // Reserve title columns after the legend and before the tick labels.
        for (const { label, onRight, color } of titles.filter(title => title.vertical)) {
          const lines: string[] = [];
          let line = "";
          for (const word of label.split(" ")) {
            tick(word.length);
            const next = line ? `${line} ${word}` : word;
            if (line && measureStandard14TextWidth(next, "Helvetica", 9) > top - bottom) {
              lines.push(line);
              line = word;
            } else line = next;
          }
          if (line) lines.push(line);
          for (const [index, line] of lines.entries()) {
            const extent = measureStandard14TextWidth(line, "Helvetica", 9);
            page.drawText(line, { x: onRight ? plotX + plotWidth - 9 - index * 12 : plotX + 9 + index * 12, y: (bottom + top - extent) / 2, size: 9, rotateRadians: Math.PI / 2, color });
          }
          if (onRight) right -= lines.length * 12 + 4;
          else left += lines.length * 12 + 4;
        }
        for (const { label, color } of titles.filter(title => !title.vertical))
          page.drawText(label, { x: (left + right - measureStandard14TextWidth(label, "Helvetica", 9)) / 2,
            y: height - plotY - plotHeight, size: 9, color });
      }
      if (!(right > left && top > bottom)) throw new Error("Invalid Calc line chart plot area");
      if (!odf) {
        const fill = child(child(plotNode, "spPr"), "solidFill");
        const color = attributes(child(fill, "srgbClr")).val;
        if (color) page.drawRect({ x: left, y: bottom, width: right - left, height: top - bottom, fill: rgb(`#${color}`) });
      }
      for (const scale of scales) for (const { value, label, width } of scale.ticks) {
        tick(); const at = scale.valuePosition(value);
        if (scale.showGrid) page.drawLine({ x1: horizontalBars ? at : left, y1: horizontalBars ? bottom : at,
          x2: horizontalBars ? at : right, y2: horizontalBars ? top : at, stroke: scale.gridStroke, strokeWidth: 0.4 });
        page.drawText(label, { x: horizontalBars ? at - width / 2 : scale.onRight ? right + 5 : left - width - 5, y: horizontalBars ? bottom - 14 : at - 3, size: 8, color: scale.color });
      }
      page.drawLine({ x1: left, y1: bottom, x2: left, y2: top, strokeWidth: 0.5 });
      if (scales.some(scale => scale.onRight)) page.drawLine({ x1: right, y1: bottom, x2: right, y2: top, strokeWidth: 0.5 });
      if (odf && !horizontalBars) {
        const axis = children(plotNode).find(value => odfObject(value)?.name === "axis" && attributes(value).dimension === "x");
        const paint = attributes(child(styles.get(attributes(axis)["style-name"]), "graphic-properties"));
        if (axis && paint.stroke !== "none") page.drawLine({ x1: left, y1: bottom, x2: right, y2: bottom,
          stroke: paint["stroke-color"] ? rgb(paint["stroke-color"]) : { r: 0, g: 0, b: 0 }, strokeWidth: length(paint["stroke-width"], 0.5) });
      }
      const categoryPosition = (index: number, categoryCount = count) => horizontalBars
        ? bottom + (index + 0.5) / categoryCount * (top - bottom)
        : left + (index + 0.5) / categoryCount * (right - left);
      for (const [axis, category] of lineCategories.size ? lineCategories : new Map([[undefined, { labels: categories, count }]])) {
        if (["1", "true"].includes(attributes(child(axis, "delete")).val ?? "")) continue;
        const atTop = attributes(child(axis, "axPos")).val === "t", color = textColor(axis ?? child(plotNode, "catAx"));
        for (let index = 0; index < category.count; index++) {
          tick(); const label = category.labels[index] ?? String(index + 1), at = categoryPosition(index, category.count);
          page.drawText(label, { x: horizontalBars ? left - measureStandard14TextWidth(label, "Helvetica", 8) - 5 : at - label.length * 2,
            y: horizontalBars ? at - 3 : atTop ? top + 5 : bottom - 14, size: 8, color });
        }
      }
      for (const [index, item] of data.entries()) {
        if (bar) {
          const groups = stacked ? 1 : data.length;
          const categoryWidth = (horizontalBars ? top - bottom : right - left) / count;
          const gapWidth = Number(attributes(child(barNode, "gapWidth")).val ?? 150);
          if (!odf && (!Number.isInteger(gapWidth) || gapWidth < 0 || gapWidth > 500)) throw new Error("Invalid Calc bar chart gap width");
          // OOXML expresses the inter-category gap as a percentage of one bar.
          const barWidth = odf ? categoryWidth * 0.6 / groups : categoryWidth / (groups + gapWidth / 100);
          const groupWidth = barWidth * groups;
          for (const [i, { start, end }] of ranges[index]!.entries()) {
            tick();
            const category = categoryPosition(i) - groupWidth / 2 + (stacked ? 0 : index * barWidth);
            const value = valuePosition(Math.min(start, end)), size = Math.abs(valuePosition(end) - valuePosition(start));
            drawFill(horizontalBars ? value : category, horizontalBars ? category : value,
              horizontalBars ? size : barWidth, horizontalBars ? barWidth : size, paints[index] ?? {}, colors[index]!);
          }
        } else {
          const valuePosition = scales.find(scale => scale.axisData.includes(item))!.valuePosition;
          const group = lineGroups.find(group => group.series.includes(item.series));
          const categoryCount = group ? lineCategories.get(group.categoryAxis)!.count : count;
          const segments: PdfPathSegment[] = [];
          let connected = false;
          for (const [i, value] of (percentage ? ranges[index]!.map(range => range.end) : item.numbers).entries()) {
            tick();
            if (!Number.isFinite(value)) { if (blanks !== "span") connected = false; continue; }
            segments.push({ kind: connected ? "line" : "move", x: categoryPosition(i, categoryCount), y: valuePosition(value) });
            connected = true;
          }
          const paint = paints[index]!;
          if (segments.length && paint.stroke !== "none") page.drawPath(segments, { stroke: colors[index]!, strokeWidth: length(paint["stroke-width"], 1.5) });
          for (const point of segments) {
            tick(); if (point.kind === "move" || point.kind === "line") drawMarker(point.x, point.y, scatterProperties[index]!, colors[index]!);
          }
        }
      }
    } else if (numbers.length) {
      const total = numbers.reduce((sum, n) => sum + Math.abs(n), 0);
      if (!(total > 0)) throw new Error("Empty Calc pie chart");
      const subBar = attributes(xml)["sub-bar"] === "true";
      const radius = Math.min(plotWidth * (subBar ? 0.32 : 0.5), plotHeight / 2);
      const cx = plotX + (subBar ? plotWidth * 0.35 : plotWidth / 2), cy = height - plotY - plotHeight / 2;
      const pieNumbers = subBar ? [...numbers.slice(0, -2), numbers.slice(-2).reduce((sum, n) => sum + Math.abs(n), 0)] : numbers;
      const chartLabels = child(child(plotNode, "pieChart"), "dLbls"), seriesLabels = child(series, "dLbls");
      const sourceCells = odf ? [] : cells(text(descendants(child(series, "val"), "f")[0]), false, includeHidden);
      let angle = Math.PI / 2 - Number(attributes(descendants(xml, "firstSliceAng")[0]).val ?? 0) * Math.PI / 180;
      for (const [index, number] of pieNumbers.entries()) {
        const end = angle + (odf ? 1 : -1) * Math.abs(number) / total * Math.PI * 2, segments: PdfPathSegment[] = [{ kind: "move", x: cx, y: cy }];
        const count = Math.max(2, Math.ceil(Math.abs(end - angle) * 32));
        for (let step = 0; step <= count; step++) { tick(); const at = angle + (end - angle) * step / count; segments.push({ kind: "line", x: cx + Math.cos(at) * radius, y: cy + Math.sin(at) * radius }); }
        segments.push({ kind: "close" }); page.drawPath(segments, { fill: colors[index]! });
        if (!odf) {
          const pointLabels = [seriesLabels, chartLabels].map(defaults => children(defaults).find(value => odfObject(value)?.name === "dLbl" && Number(attributes(child(value, "idx")).val) === index));
          const property = (name: string) => [...pointLabels, seriesLabels, chartLabels].map(value => child(value, name)).find(Boolean);
          const flag = (name: string) => ["1", "true"].includes(attributes(property(name)).val ?? "");
          const numberFormat = attributes(property("numFmt"));
          const format = ["1", "true"].includes(numberFormat.sourceLinked ?? "")
            ? sourceCells[index]?.cell?.format ?? "General" : numberFormat.formatCode ?? "General";
          const value = flag("showVal") ? await formatting.format({ kind: "number", value: number }, format, context, { dateSystem: book.dateSystem ?? "1900" }) : "";
          const label = [flag("showCatName") ? labels[index] ?? String(index + 1) : "", value].filter(Boolean).join("; ");
          const at = (angle + end) / 2;
          if (label) page.drawText(label, { x: cx + Math.cos(at) * radius * 0.55 - label.length * 2, y: cy + Math.sin(at) * radius * 0.55, size: 8 });
        }
        angle = end;
      }
      if (subBar) {
        const left = plotX + plotWidth * 0.8, barWidth = plotWidth * 0.1, barHeight = radius * 1.6;
        let bottom = cy - barHeight / 2;
        const sum = numbers.slice(-2).reduce((sum, n) => sum + Math.abs(n), 0);
        for (let index = numbers.length - 2; index < numbers.length; index++) { const h = Math.abs(numbers[index]!) / sum * barHeight; page.drawRect({ x: left, y: bottom, width: barWidth, height: h, fill: colors[index]! }); bottom += h; }
        for (const sign of [-1, 1]) page.drawLine({ x1: cx + radius * 0.7, y1: cy + sign * radius * 0.7, x2: left, y2: cy + sign * barHeight / 2, strokeWidth: 0.5 });
      }
    }
    if (cartesian) for (const axis of children(plotNode).filter(value => odfObject(value)?.name === "axis")) {
      const title = child(axis, "title"), label = text(title);
      if (!label) continue;
      tick();
      const a = attributes(title), style = styles.get(a["style-name"]);
      const size = length(attributes(child(style, "text-properties"))["font-size"], 9);
      const angle = Number(attributes(child(style, "chart-properties"))["rotation-angle"] ?? 0) * Math.PI / 180;
      if (!Number.isFinite(angle)) throw new Error("Invalid Calc axis title rotation");
      // ODF anchors the title's text box; PDF text positions its baseline.
      page.drawText(label, { x: length(a.x) + Math.sin(angle) * size,
        y: height - length(a.y) - Math.cos(angle) * size, size, rotateRadians: angle });
    }
    if (legend) {
      const a = attributes(legend), legendX = odf ? length(a.x, width - 40) : legendLeft, top = odf ? length(a.y, 20) : legendTop + 3;
      const legendColors = [...colors, ...regressionLegends.map(entry => entry.color)];
      const legendLabels = [...colors.map((_, index) => labels[index] || String(index + 1)), ...regressionLegends.map(entry => entry.label)];
      if (odf && colors.length) {
        const paint = attributes(child(styles.get(a["style-name"]), "graphic-properties"));
        if (paint.fill !== undefined) {
          if (!["none", "solid", "gradient", "hatch"].includes(paint.fill)) throw new Error("Unsupported Calc legend fill");
          let labelWidth = 0;
          for (const label of legendLabels) { tick(); labelWidth = Math.max(labelWidth, measureStandard14TextWidth(label, "Helvetica", 8)); }
          // Include the swatches, text, and 3pt of padding around all entries.
          drawFill(legendX - 3, height - top - (legendColors.length - 1) * 12 - 8, labelWidth + swatchWidth + 9, legendColors.length * 12,
            paint, rgb(paint["fill-color"] ?? "#ffffff"));
        }
      }
      for (const [index, color] of area ? [...legendColors.entries()].reverse() : legendColors.entries()) {
        const left = legendX + (legendOffsets[index]?.x ?? 0);
        const row = height - top - (odf ? (area ? colors.length - index - 1 : index) * 12 : legendOffsets[index]?.y ?? 0);
        const regression = regressionLegends[index - colors.length];
        if (regression) {
          if (regression.strokeWidth) page.drawLine({ x1: left, y1: row - 2, x2: left + swatchWidth, y2: row - 2, stroke: color, strokeWidth: regression.strokeWidth });
        } else if (bar || area) drawFill(left, row - 5, 6, 6, paints[index] ?? {}, color);
        else if (scatter || line) {
          const paint = paints[index]!;
          const properties = scatterProperties[index]!;
          if (paint.stroke !== "none") page.drawLine({ x1: left, y1: row - 2, x2: left + swatchWidth, y2: row - 2,
            stroke: paint["stroke-color"] ? rgb(paint["stroke-color"]) : color, strokeWidth: length(paint["stroke-width"], 1.5) });
          drawMarker(left + swatchWidth / 2, row - 2, properties, color);
        }
        else page.drawRect({ x: left, y: row - 5, width: 6, height: 6, fill: color });
        page.drawText(legendLabels[index]!, { x: left + swatchWidth + 3, y: row - 5, size: 8 });
      }
    }
    context.signal.throwIfAborted();
    const bytes = await drainCooperativeSteps(renderDisplayListToPngSteps(page.evaluateDisplayList(), { scale: 2 }), context.signal);
    tick(bytes.length);
    let encoded = ""; for (let offset = 0; offset < bytes.length; offset += 8192) encoded += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
    output.push({ source: "Gnumeric_XmlIO:sax", kind: "Objects", disposition: "retained", data: node("Objects", {}, [node("SheetObjectImage", {
      ObjectOffset: `${x} ${y} ${width} ${height}`, AnchorMode: "2"
    }, [node("Content", {}, [], btoa(encoded), "")])]) });
  }
  return output;
}
