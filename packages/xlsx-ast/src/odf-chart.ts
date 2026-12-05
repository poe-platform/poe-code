import type { Workbook, Sheet, Cell, ImportedValue } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { metadataNode, escapeXlsx, type MetadataNode, type ElementWriter } from "@poe-code/spreadsheet-engine/codecs/xlsx-write-support";
import { readOdfStyleDefinitions } from "@poe-code/spreadsheet-engine/codecs/odf-read-styles";
import type { XmlElement } from "@poe-code/safe-fs/xml";
import { odfObject, odfChildren, odfNamespaces } from "@poe-code/spreadsheet-engine/codecs/odf-write-support";
import { parseExpression } from "@poe-code/spreadsheet-engine/formulas/parser";
import { odfGrammar, excelGrammar } from "@poe-code/spreadsheet-engine/formulas/conventions";
import { serializeExpression } from "@poe-code/spreadsheet-engine/formulas/serialization";

const chartNamespace = "http://schemas.openxmlformats.org/drawingml/2006/chart";
const drawingNamespace = "http://schemas.openxmlformats.org/drawingml/2006/main";
const relationships = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const child = (node: MetadataNode | undefined, name: string) => node?.children.find(n => n.name === name);
const attrs = (node: MetadataNode | undefined) => node?.attributes ?? {};
function unsupported(detail: string): never {
  throw new SsconvertError("unsupported-feature", `Unsupported ODF drawing: ${detail}`);
}
function length(value: string | undefined): number {
  if (!value) return 0;
  const unit = value.slice(-2), factor = { cm: 360000, mm: 36000, in: 914400, pt: 12700, pc: 152400 }[unit];
  const result = Number(value.slice(0, -2)) * (factor ?? NaN);
  if (!Number.isFinite(result) || result < 0) unsupported("invalid chart dimension");
  return Math.round(result);
}
interface OdfChartParts {
  readonly parts: readonly { name: string; content: string | Uint8Array; type?: string }[];
  readonly drawing: string;
}

/** Translate cell-anchored ODF column and line charts before the ZIP writer starts. */
export async function writeOdfCharts(book: Workbook, sheet: Sheet, number: number, xml: ElementWriter,
  charge: (amount?: number) => void, context: CapabilityContext, cells: (sheet: Sheet) => Iterable<Cell> | AsyncIterable<Cell>): Promise<OdfChartParts | undefined> {
  const parts: { name: string; content: string | Uint8Array; type?: string }[] = [];
  const anchors: string[] = [], chartRelations: string[] = [];
  const emitted = new Set<string>(), duplicates: MetadataNode[] = [];
  function descendants(node: MetadataNode | undefined, name: string): MetadataNode[] {
    charge();
    return node ? [...(node.name === name ? [node] : []), ...node.children.flatMap(n => descendants(n, name))] : [];
  }
  function text(node: MetadataNode | undefined): string {
    charge(); return node ? node.text + node.children.map(text).join("") : "";
  }
  const relation = (id: string, type: string, target: string) => xml("Relationship", { Id: id, Type: relationships + "/" + type, Target: target });
  const relations = (content: string) => xml("Relationships", { xmlns: "http://schemas.openxmlformats.org/package/2006/relationships" }, content);
  for (const record of sheet.unsupportedRecords ?? []) {
    if (record.source !== "Gnumeric_OpenCalc:openoffice") continue;
    const data = odfObject(record.data), root = metadataNode(data?.xml, charge);
    const frames = descendants(root, "frame");
    // The ODF reader retains whole cells and tables as well as their individual drawings.
    if (["table", "table-cell"].includes(record.kind)) { duplicates.push(...frames); continue; }
    for (const frame of frames) {
      if (!frame.namespace.endsWith("drawing:1.0") && frame.namespace !== "http://openoffice.org/2000/drawing") unsupported("unknown frame namespace");
      const href = attrs(child(frame, "object")).href;
      if (!href || frame.children.some(n => !["object", "image", "p"].includes(n.name))) unsupported("not an embedded chart frame");
      const path = decodeURIComponent(href.startsWith("./") ? href.slice(2) : href);
      const document = (suffix: string) => odfObject(book.unsupportedRecords?.find(r =>
        r.kind === "embedded-document" && odfObject(r.data)?.path === path + "/" + suffix)?.data)?.xml;
      const source = metadataNode(document("content.xml"), charge), definitions = metadataNode(document("styles.xml"), charge);
      function styleXml(value: ImportedValue): XmlElement {
        charge();
        const node = odfObject(value)!;
        return { kind: "element", name: String(node.name), localName: String(node.name), namespace: String(node.namespace),
          text: String(node.text ?? ""), children: odfChildren(value).map(styleXml), content: [], namespaces: new Map(),
          attributes: (Array.isArray(node.attributes) ? node.attributes : []).map(value => {
            const a = odfObject(value)!;
            return { name: String(a.name), localName: String(a.name), namespace: String(a.namespace), value: String(a.value) };
          }) };
      }
      const chartStyles = readOdfStyleDefinitions([document("styles.xml"), document("content.xml")]
        .filter((value): value is ImportedValue => value !== undefined)
        .map(value => styleXml({ ...odfObject(value), children: odfChildren(value).filter(value =>
          ["styles", "automatic-styles"].includes(String(odfObject(value)?.name))) })), charge);
      const chart = descendants(source, "chart").find(n => n.attributes.class);
      if (!chart || !["chart:bar", "chart:line"].includes(chart.attributes.class!)) unsupported("only column and line charts are supported");
      const line = chart.attributes.class === "chart:line";
      const styles = new Map([...descendants(definitions, "style"), ...descendants(source, "style")].map(n => [n.attributes.name, n]));
      const properties = (node: MetadataNode | undefined, kind: string) => attrs(child(styles.get(attrs(node)["style-name"]), kind));
      if (chart.children.some(n => !["title", "legend", "plot-area", "table"].includes(n.name)) ||
        [...styles.values()].some(n => n.attributes["parent-style-name"])) unsupported("unsupported chart content or inherited style");
      const plot = child(chart, "plot-area"), plotStyle = properties(plot, "chart-properties");
      const percentage = plotStyle.percentage === "true";
      if (!plot || ["three-dimensional", "vertical"].some(key => plotStyle[key] === "true") ||
        plotStyle.stacked === "true" && !percentage) unsupported("unsupported chart layout");
      if (line && plotStyle.interpolation && plotStyle.interpolation !== "none") unsupported("unsupported line chart interpolation");
      const series = plot.children.filter(n => n.name === "series");
      if (!series.length || series.some(n => n.attributes.class && n.attributes.class !== chart.attributes.class)) unsupported("unsupported chart series");
      if (descendants(chart, "regression-curve").length || descendants(chart, "error-indicator").length) unsupported("chart trendline or error bars");
      const id = `odf${number}-${anchors.length + 1}`, images: string[] = [];
      function color(value: string | undefined): string {
        if (!value || value.length !== 7 || value[0] !== "#" || [...value.slice(1).toLowerCase()].some(c => !"0123456789abcdef".includes(c))) unsupported("invalid chart color");
        return xml("a:srgbClr", { val: value.slice(1) });
      }
      function paint(node: MetadataNode | undefined, lineSeries = false): string {
        const p = properties(node, "graphic-properties");
        let fill = "";
        if (p.fill === "none") fill = xml("a:noFill");
        else if (p.fill === "gradient") {
          const gradient = descendants(definitions, "gradient").find(n => n.attributes.name === p["fill-gradient-name"]);
          const g = attrs(gradient);
          if (g.style !== "linear" || ![undefined, "0%"].includes(g.border) || [g["start-intensity"], g["end-intensity"]].some(v => v !== undefined && v !== "100%")) unsupported("unsupported chart gradient");
          const angle = Number(g.angle ?? 0);
          if (!Number.isFinite(angle)) unsupported("invalid chart gradient angle");
          fill = xml("a:gradFill", { rotWithShape: 1 }, xml("a:gsLst", {},
            xml("a:gs", { pos: 0 }, color(g["start-color"])) + xml("a:gs", { pos: 100000 }, color(g["end-color"]))) +
            xml("a:lin", { ang: ((90 - angle / 10) % 360 + 360) % 360 * 60000, scaled: 0 }));
        } else if (p.fill === "hatch") {
          const hatch = attrs(descendants(definitions, "hatch").find(n => n.attributes.name === p["fill-hatch-name"]));
          // LibreOffice's 0.76 mm orthogonal double hatch maps to DrawingML's large grid.
          // Other spacing/angles cannot be preserved by this preset.
          if (hatch.style !== "double" || length(hatch.distance) !== 27360 || Number(hatch.rotation ?? 0) % 900 !== 0)
            unsupported("unsupported chart hatch geometry");
          fill = xml("a:pattFill", { prst: "lgGrid" }, xml("a:fgClr", {}, color(hatch.color)) +
            xml("a:bgClr", {}, p["fill-hatch-solid"] === "true" ? color(p["fill-color"]) :
              xml("a:srgbClr", { val: "FFFFFF" }, xml("a:alpha", { val: 0 }))));
        } else if (p.fill === "bitmap") {
          const image = descendants(definitions, "fill-image").find(n => n.attributes.name === p["fill-image-name"]);
          const href = attrs(image).href;
          if (!href || href.includes(":") || href.includes("\\") || href.startsWith("/")) unsupported("invalid chart bitmap URI");
          const segments = path.split("/");
          for (const segment of decodeURIComponent(href).split("/")) {
            if (segment === "..") { if (!segments.length) unsupported("invalid chart bitmap path"); segments.pop(); }
            else if (segment && segment !== ".") segments.push(segment);
          }
          const resource = odfObject(book.unsupportedRecords?.find(r => r.kind === "embedded-resource" && odfObject(r.data)?.path === segments.join("/"))?.data);
          if (resource?.encoding !== "hex" || typeof resource.bytes !== "string") unsupported("missing chart bitmap");
          const hex = resource.bytes;
          charge(hex.length);
          if (hex.length % 2 || [...hex.toLowerCase()].some(c => !"0123456789abcdef".includes(c))) unsupported("invalid chart bitmap");
          const bytes = Uint8Array.from({ length: hex.length / 2 }, (_, i) => Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16));
          const extension = bytes[0] === 137 ? "png" : bytes[0] === 255 ? "jpeg" : unsupported("unsupported chart bitmap format");
          const imageId = `rId${images.length + 1}`, name = `${id}-${images.length + 1}.${extension}`;
          parts.push({ name: "xl/media/" + name, content: bytes, type: "image/" + extension });
          images.push(relation(imageId, "image", "../media/" + name));
          if (["fill-image-width", "fill-image-height", "fill-image-ref-point-x", "fill-image-ref-point-y", "tile-repeat-offset"].some(key => p[key] !== undefined))
            unsupported("unsupported chart bitmap sizing or offset");
          if (p.repeat && !["repeat", "stretch"].includes(p.repeat)) unsupported("unsupported chart bitmap repeat");
          fill = xml("a:blipFill", { rotWithShape: 0 }, xml("a:blip", { "r:embed": imageId }) +
            (p.repeat === "stretch" ? xml("a:stretch", {}, xml("a:fillRect")) : xml("a:tile", { tx: 0, ty: 0, sx: 100000, sy: 100000, algn: "ctr" })));
        } else if (p.fill && p.fill !== "solid") unsupported("unsupported chart fill");
        else if (p["fill-color"]) fill = xml("a:solidFill", {}, color(p["fill-color"]));
        let stroke = "";
        if (p.stroke === "none") stroke = xml("a:ln", {}, xml("a:noFill"));
        else if (p.stroke === "solid" || !p.stroke && lineSeries) stroke = xml("a:ln", { w: p["stroke-width"] ? length(p["stroke-width"]) : undefined }, xml("a:solidFill", {}, color(p["stroke-color"] ?? "#000000")));
        else if (p.stroke) unsupported("unsupported chart stroke");
        return fill || stroke ? xml("c:spPr", {}, fill + stroke) : "";
      }
      function marker(node: MetadataNode): string {
        const p = { ...plotStyle, ...properties(node, "chart-properties") };
        if (!p["symbol-type"] || p["symbol-type"] === "automatic") return "";
        if (p["symbol-type"] === "none") return xml("c:marker", {}, xml("c:symbol", { val: "none" }));
        const symbols: Record<string, string> = { square: "square", diamond: "diamond", "arrow-down": "triangle", "arrow-up": "triangle",
          circle: "circle", "x": "x", plus: "plus", asterisk: "star", "horizontal-bar": "dash" };
        const symbol = symbols[p["symbol-name"] ?? ""];
        if (p["symbol-type"] !== "named-symbol" || !symbol) unsupported("unsupported line chart marker");
        const width = length(p["symbol-width"]), height = length(p["symbol-height"]);
        // DrawingML markers have a single integer point size; match Calc's rounding.
        const size = Math.ceil(width / 12700);
        if (width !== height || size < 2 || size > 72) unsupported("unsupported line chart marker size");
        const g = properties(node, "graphic-properties");
        return xml("c:marker", {}, xml("c:symbol", { val: symbol }) + xml("c:size", { val: size }) +
          (g["fill-color"] ? xml("c:spPr", {}, xml("a:solidFill", {}, color(g["fill-color"]))) : ""));
      }
      function rich(node: MetadataNode | undefined): string {
        const p = properties(node, "text-properties");
        return xml("a:bodyPr") + xml("a:lstStyle") + xml("a:p", {}, xml("a:r", {},
          xml("a:rPr", { lang: "en-US", sz: p["font-size"] ? Math.round(length(p["font-size"]) / 127) : undefined, b: p["font-weight"] === "bold" ? 1 : undefined },
            (p.color ? xml("a:solidFill", {}, color(p.color)) : "") + (p["font-family"] ? xml("a:latin", { typeface: p["font-family"] }) : "")) +
          xml("a:t", {}, escapeXlsx(text(node)))));
      }
      function layout(node: MetadataNode | undefined, inner = false): string {
        const a = attrs(node), width = length(chart!.attributes.width), height = length(chart!.attributes.height);
        if (!node || !a.x || !a.y || !width || !height) return xml("c:layout");
        return xml("c:layout", {}, xml("c:manualLayout", {}, (inner ? xml("c:layoutTarget", { val: "inner" }) : "") +
          xml("c:xMode", { val: "edge" }) + xml("c:yMode", { val: "edge" }) +
          xml("c:x", { val: length(a.x) / width }) + xml("c:y", { val: length(a.y) / height }) +
          (a.width ? xml("c:w", { val: length(a.width) / width }) : "") + (a.height ? xml("c:h", { val: length(a.height) / height }) : "")));
      }
      function title(node: MetadataNode | undefined): string {
        return node ? xml("c:title", {}, xml("c:tx", {}, xml("c:rich", {}, rich(node))) + layout(node) + xml("c:overlay", { val: 0 })) : "";
      }
      function reference(value: string | undefined): string {
        if (!value) unsupported("missing chart data range");
        const parsed = parseExpression(`=[${value}]`, { grammar: odfGrammar, workbook: book, position: { sheet: sheet.id, row: 0, column: 0 },
          signal: context.signal, onWork: charge, maximumDepth: context.limits.formulaDepth });
        if (!parsed.ok || parsed.document.root.kind !== "reference") unsupported("invalid chart data range");
        const ref = parsed.document.root;
        for (const endpoint of [ref.first, ref.last ?? ref.first]) {
          if (endpoint.workbook || !endpoint.row || !endpoint.column || endpoint.sheet && !book.sheets.some(s => s.name === endpoint.sheet || s.id === endpoint.sheet)) unsupported("external or invalid chart data range");
        }
        const fixed = (endpoint: typeof ref.first) => ({ ...endpoint, sheetRelative: false,
          row: { value: endpoint.row!.value, relative: false }, column: { value: endpoint.column!.value, relative: false } });
        return escapeXlsx(serializeExpression({ ...parsed.document, root: { ...ref, first: fixed(ref.first), ...(ref.last ? { last: fixed(ref.last) } : {}) } }, excelGrammar, false, true).slice(1));
      }
      const axes = plot.children.filter(n => n.name === "axis");
      if (axes.length !== 2 || axes.some(n => !["x", "y"].includes(n.attributes.dimension ?? ""))) unsupported("unsupported chart axes");
      const categories = child(axes.find(n => n.attributes.dimension === "x"), "categories");
      const categoryRange = attrs(categories)["cell-range-address"];
      const categoryFormula = reference(categoryRange);
      // A rectangular range represents hierarchical categories, including blank levels.
      const parsedCategories = parseExpression(`=[${categoryRange}]`, { grammar: odfGrammar, workbook: book, position: { sheet: sheet.id, row: 0, column: 0 }, onWork: charge });
      const catRef = parsedCategories.ok && parsedCategories.document.root.kind === "reference" ? parsedCategories.document.root : undefined;
      const multi = catRef?.last && catRef.first.row?.value !== catRef.last.row?.value && catRef.first.column?.value !== catRef.last.column?.value;
      const seriesXml = series.map((s, index) => {
        if (s.children.some(n => n.name !== "data-point") || s.children.some(n => n.attributes["style-name"])) unsupported("unsupported chart point style");
        return xml("c:ser", {}, xml("c:idx", { val: index }) + xml("c:order", { val: index }) +
          xml("c:tx", {}, xml("c:strRef", {}, xml("c:f", {}, reference(s.attributes["label-cell-address"])))) + paint(s, line) + (line ? marker(s) : "") +
          xml("c:cat", {}, xml(multi ? "c:multiLvlStrRef" : "c:strRef", {}, xml("c:f", {}, categoryFormula))) +
          xml("c:val", {}, xml("c:numRef", {}, xml("c:f", {}, reference(s.attributes["values-cell-range-address"])))) +
          (line ? xml("c:smooth", { val: 0 }) : ""));
      }).join("");
      const axisParts: string[] = [];
      for (const axis of axes) {
        const horizontal = axis.attributes.dimension === "x", p = properties(axis, "chart-properties");
        if (["logarithmic", "reverse-direction"].some(key => p[key] === "true") || p.minimum || p.maximum) unsupported("unsupported chart axis scale");
        // Percent axes use their own number style, not the raw series' currency format.
        const linked = p["link-data-style-to-source"] === "true" && (horizontal || !percentage);
        const axisStyle = chartStyles.resolve(axis.attributes["style-name"], "chart");
        const dataStyle = axisStyle?.attributes.find(a => a.localName === "data-style-name"
          && [odfNamespaces.style, "http://openoffice.org/2000/style"].includes(a.namespace))?.value;
        let format = chartStyles.resolveFormat(dataStyle ?? "") ?? (percentage && !horizontal ? "0%" : "General");
        if (linked) {
          format = "General";
          const range = horizontal ? categoryRange : series[0]!.attributes["values-cell-range-address"];
          const parsed = parseExpression(`=[${range}]`, { grammar: odfGrammar, workbook: book,
            position: { sheet: sheet.id, row: 0, column: 0 }, signal: context.signal, onWork: charge, maximumDepth: context.limits.formulaDepth });
          if (parsed.ok && parsed.document.root.kind === "reference") {
            const { first, last = first } = parsed.document.root;
            const sourceSheet = first.sheet ? book.sheets.find(s => s.name === first.sheet || s.id === first.sheet) : sheet;
            if (sourceSheet && first.row && first.column && last.row && last.column) {
              for await (const cell of cells(sourceSheet)) {
                charge();
                if (cell.row >= Math.min(first.row.value, last.row.value) && cell.row <= Math.max(first.row.value, last.row.value) &&
                  cell.column >= Math.min(first.column.value, last.column.value) && cell.column <= Math.max(first.column.value, last.column.value) && cell.format) {
                  format = cell.format; break;
                }
              }
            }
          }
        }
        axisParts.push(xml(horizontal ? "c:catAx" : "c:valAx", {}, xml("c:axId", { val: horizontal ? 1 : 2 }) +
          xml("c:scaling", {}, xml("c:orientation", { val: "minMax" })) + xml("c:axPos", { val: horizontal ? "b" : "l" }) +
          (child(axis, "grid") ? xml("c:majorGridlines", {}, xml("c:spPr", {}, xml("a:ln", {}, xml("a:solidFill", {},
            color(properties(child(axis, "grid"), "graphic-properties")["stroke-color"] ?? "#000000"))))) : "") + title(child(axis, "title")) +
          xml("c:numFmt", { formatCode: format, sourceLinked: linked ? 1 : 0 }) + xml("c:tickLblPos", { val: "nextTo" }) +
          xml("c:crossAx", { val: horizontal ? 2 : 1 }) + xml("c:crosses", { val: "autoZero" }) +
          (horizontal ? xml("c:lblOffset", { val: 100 }) : xml("c:crossBetween", { val: line ? "midCat" : "between" }))));
      }
      const axisXml = axisParts.join("");
      const legend = child(chart, "legend");
      const content = xml("c:chartSpace", { "xmlns:c": chartNamespace, "xmlns:a": drawingNamespace, "xmlns:r": relationships },
        xml("c:chart", {}, title(child(chart, "title")) + xml("c:plotArea", {}, layout(child(plot, "coordinate-region") ?? plot, true) +
          xml(line ? "c:lineChart" : "c:barChart", {}, (line ? "" : xml("c:barDir", { val: "col" })) +
            xml("c:grouping", { val: percentage ? "percentStacked" : line ? "standard" : "clustered" }) + seriesXml +
            (line ? xml("c:smooth", { val: 0 }) : xml("c:gapWidth", { val: 150 }) + (percentage ? xml("c:overlap", { val: 100 }) : "")) +
            xml("c:axId", { val: 1 }) + xml("c:axId", { val: 2 })) + axisXml + paint(child(plot, "wall"))) +
          (legend ? xml("c:legend", {}, xml("c:legendPos", { val: "r" }) + layout(legend) + xml("c:overlay", { val: 0 }) + paint(legend)) : "") +
          xml("c:plotVisOnly", { val: plotStyle["include-hidden-cells"] === "true" ? 0 : 1 }) + xml("c:dispBlanksAs", { val: "gap" })) + paint(chart));
      parts.push({ name: `xl/charts/${id}.xml`, content, type: "application/vnd.openxmlformats-officedocument.drawingml.chart+xml" });
      if (images.length) parts.push({ name: `xl/charts/_rels/${id}.xml.rels`, content: relations(images.join("")) });
      const frameAttrs = frame.attributes, width = length(frameAttrs.width), height = length(frameAttrs.height);
      const row = Number(data?.row ?? 0), column = Number(data?.column ?? 0);
      if (!(width > 0 && height > 0) || !Number.isSafeInteger(row) || !Number.isSafeInteger(column) || row < 0 || column < 0) unsupported("invalid chart anchor");
      const chartId = `rId${anchors.length + 1}`;
      // Sheet drawings use absolute coordinates, not offsets within the first cell.
      // Calc discards oversized cell offsets on import.
      const absolute = data?.row === undefined && data?.column === undefined;
      anchors.push(xml(absolute ? "xdr:absoluteAnchor" : "xdr:oneCellAnchor", {},
        (absolute ? xml("xdr:pos", { x: length(frameAttrs.x), y: length(frameAttrs.y) }) :
          xml("xdr:from", {}, xml("xdr:col", {}, String(column)) + xml("xdr:colOff", {}, String(length(frameAttrs.x))) +
            xml("xdr:row", {}, String(row)) + xml("xdr:rowOff", {}, String(length(frameAttrs.y))))) + xml("xdr:ext", { cx: width, cy: height }) +
        xml("xdr:graphicFrame", { macro: "" }, xml("xdr:nvGraphicFramePr", {}, xml("xdr:cNvPr", { id: anchors.length + 1, name: frameAttrs.name ?? id }) + xml("xdr:cNvGraphicFramePr")) +
          xml("xdr:xfrm", {}, xml("a:off", { x: 0, y: 0 }) + xml("a:ext", { cx: 0, cy: 0 })) + xml("a:graphic", {}, xml("a:graphicData", { uri: chartNamespace },
            xml("c:chart", { "xmlns:c": chartNamespace, "r:id": chartId })))) + xml("xdr:clientData")));
      chartRelations.push(relation(chartId, "chart", `../charts/${id}.xml`));
      const key = JSON.stringify(frame); charge(key.length); emitted.add(key);
    }
  }
  for (const frame of duplicates) {
    const key = JSON.stringify(frame); charge(key.length);
    if (!emitted.has(key)) unsupported("unanchored chart frame");
  }
  if (!anchors.length) return undefined;
  const drawing = `drawings/odf${number}.xml`;
  parts.push({ name: "xl/" + drawing, content: xml("xdr:wsDr", { "xmlns:xdr": "http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing", "xmlns:a": drawingNamespace, "xmlns:r": relationships }, anchors.join("")), type: "application/vnd.openxmlformats-officedocument.drawing+xml" });
  parts.push({ name: `xl/drawings/_rels/odf${number}.xml.rels`, content: relations(chartRelations.join("")) });
  return { parts, drawing };
}
