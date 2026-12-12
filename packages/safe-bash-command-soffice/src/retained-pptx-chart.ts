import { IntegerTable, type PagedStorage } from "@poe-code/safe-fs/storage";
import { formatPdfNumber } from "@poe-code/pdf-ast";
import { createAxisMap } from "@poe-code/spreadsheet-engine/rendering/chart/axis";
import { yieldTurn } from "safe-bash-contracts/yield";
import type { XmlRange } from "@poe-code/office-xml";
import type { OfficeElement, OfficeXml } from "./retained-office-xml.js";
import type { RetainedPdf } from "./retained-pdf-storage.js";
import type { SofficeSnapshot } from "./retained-input.js";
import { RetainedSpans } from "./retained-spans.js";
import { docxRunWidth } from "./docx-run-size.js";
import { docxRunFont } from "./docx-run-font.js";
import { docxFontAscent, docxFontBoundingHeight, docxFontHeight, pptxFontLineHeight } from "./docx-font-height.js";
import { SlideRecords } from "./retained-slide.js";

/** Render cached DrawingML bar, line, area, scatter, pie and doughnut data without buffering a chart or workbook. */
export async function renderRetainedPptxChart(pdf: RetainedPdf, storage: PagedStorage, index: OfficeXml,
  frame: { x: number; y: number; width: number; height: number }, signal: AbortSignal,
  themeAccents: () => Promise<readonly (number | undefined)[]>,
  themeFonts: {major?: string | undefined; minor?: string | undefined}): Promise<void> {
  const root: OfficeElement = { first: -1, open: -1, end: index.count, name: { start: 0, length: 0 }, body: { start: 0, length: 0 } };
  const child = async (parent: OfficeElement, name: string) => {
    let depth = 0;
    for (let token = parent.open + 1; token < parent.end; token++) {
      const current = await index.token(token);
      if (current.kind === "start-name" && depth === 0 && await index.name(current.range) === name) {
        for await (const element of index.elements(token, parent.end, [name], true)) return element;
      }
      if (current.kind === "start-end" && !current.empty) depth++;
      if (current.kind === "end-name") depth--;
    }
    return undefined;
  };
  const scalar = async (range: XmlRange | undefined, attribute = false) => {
    if (!range) return undefined;
    let value = "";
    for await (const bytes of index.xml.value(range, attribute)) {
      if (value.length + bytes.length > 128) throw new Error("Invalid PPTX chart scalar");
      value += new TextDecoder().decode(bytes);
    }
    return value;
  };
  const property = async (parent: OfficeElement, name: string) => {
    const element = await child(parent, name);
    return element ? scalar(await index.attribute(element, "val"), true) : undefined;
  };
  const fill = async (parent: OfficeElement) => {
    const source = scatter ? await child(parent, "marker") : parent;
    const properties = source && await child(source, "spPr"), solid = properties && await child(properties, "solidFill");
    const color = solid && await property(solid, "srgbClr");
    if (!color || color.length !== 6 || [...color].some(char => !"0123456789abcdefABCDEF".includes(char))) return undefined;
    return Number.parseInt(color, 16);
  };
  const markerSymbol = async (parent: OfficeElement) => {
    const marker = await child(parent, "marker");
    if (!marker) return undefined;
    const symbol = await property(marker, "symbol");
    if (symbol === undefined) return undefined;
    if (symbol === "auto" || symbol === "square") return 0;
    if (symbol === "circle") return 1;
    if (symbol === "none") return 2;
    throw new Error(`Unsupported PPTX scatter marker symbol: ${symbol}`);
  };
  const retainText = async (parent: OfficeElement, tags: readonly string[]) => {
    const spans = new RetainedSpans(storage, signal);
    for await (const element of index.elements(parent.open + 1, parent.end, tags)) {
      const position = storage.allocate(0); let size = 0;
      for await (const bytes of index.xml.value(element.body)) { await storage.append(bytes); size += bytes.length; }
      await spans.add({ position, size });
    }
    return spans.finish();
  };
  const space = await child(root, "chartSpace"), chart = space && await child(space, "chart"), plot = chart && await child(chart, "plotArea"), bars = plot && await child(plot, "barChart"),
    area = plot && await child(plot, "areaChart"), scatter = plot && await child(plot, "scatterChart"), line = plot && await child(plot, "lineChart"), doughnut = plot && await child(plot, "doughnutChart"),
    pie = (plot && await child(plot, "pieChart")) ?? doughnut, data = bars ?? line ?? area ?? pie ?? scatter;
  const direction = bars && await property(bars, "barDir"), horizontal = direction === "bar";
  const grouping = bars && await property(bars, "grouping"), percent = grouping === "percentStacked";
  const stacked = percent || grouping === "stacked";
  if (!chart || !plot || !data || (bars ? !["col", "bar"].includes(direction ?? "") || !["clustered", "stacked", "percentStacked"].includes(grouping ?? "")
    : (line || area) && ![undefined, "standard"].includes(await property(data, "grouping"))))
    throw new Error("Unsupported PPTX chart type: expected clustered or stacked columns or bars, ordinary lines or areas, scatter markers, pies or doughnuts");
  // Do not silently omit a second plot in a combination chart.
  for (let token = plot.open + 1; token < plot.end; token++) {
    const current = await index.token(token);
    if (current.kind === "start-name" && (await index.name(current.range)).endsWith("Chart") && token !== data.first)
      throw new Error("Unsupported PPTX combination chart");
  }
  const series = new SlideRecords(storage, 6), points = new SlideRecords(storage, 5), categoryLabels = new SlideRecords(storage, 3);
  let minimum = Infinity, maximum = -Infinity, xMinimum = Infinity, xMaximum = -Infinity, categories = 0;
  let positiveMinimum = Infinity, xPositiveMinimum = Infinity;
  for await (const entry of index.elements(data.open + 1, data.end, ["ser"])) {
    const labels = new IntegerTable(storage), cat = await child(entry, "cat"), values = await child(entry, scatter ? "yVal" : "val"), tx = await child(entry, "tx");
    // LibreOffice markers retain the default data-point blue independently of series paint.
    const seriesFill = await fill(entry) ?? (scatter ? 0x99ccff : -1), overrides = new IntegerTable(storage);
    const seriesMarker = scatter ? await markerSymbol(entry) ?? 0 : 0, markerOverrides = new IntegerTable(storage);
    for await (const point of index.elements(entry.open + 1, entry.end, ["dPt"])) {
      const id = Number(await property(point, "idx")), color = await fill(point);
      if (!Number.isSafeInteger(id) || id < 0) throw new Error("Invalid PPTX chart point index");
      if (color !== undefined) await overrides.set(BigInt(id), BigInt(color));
      const symbol = scatter ? await markerSymbol(point) : undefined;
      if (symbol !== undefined) await markerOverrides.set(BigInt(id), BigInt(symbol));
    }
    const pointIndex = async (point: OfficeElement) => {
      const value = Number(await scalar(await index.attribute(point, "idx"), true));
      if (!Number.isSafeInteger(value) || value < 0) throw new Error("Invalid PPTX chart point index");
      return value;
    };
    // Retain x values on disk and join caches by OOXML index, never by iteration order.
    const xValues = new SlideRecords(storage, 1), xIndices = new IntegerTable(storage);
    let markerSize = 5;
    if (scatter) {
      const marker = await child(entry, "marker"), size = marker && await property(marker, "size");
      if (size !== undefined) {
        const value = size.trim();
        markerSize = Number(value);
        if (!value || [...value].some(char => !"0123456789".includes(char)) || !Number.isInteger(markerSize) || markerSize < 2 || markerSize > 72)
          throw new Error("Invalid PPTX chart marker size");
      }
      const style = await property(scatter, "scatterStyle"), properties = await child(entry, "spPr"), stroke = properties && await child(properties, "ln");
      if (style !== "marker" && !(style === "lineMarker" && stroke && await child(stroke, "noFill")))
        throw new Error("Unsupported connected PPTX scatter chart");
      const xVal = await child(entry, "xVal");
      if (xVal) for await (const point of index.elements(xVal.open + 1, xVal.end, ["pt"])) {
        const id = await pointIndex(point), value = await child(point, "v"), raw = value && await scalar(value.body);
        if (!raw?.trim()) continue;
        const number = Number(raw);
        if (!Number.isFinite(number)) throw new Error("Invalid PPTX chart value");
        await xIndices.set(BigInt(id), BigInt(xValues.count));
        await xValues.add([number]);
        await yieldTurn(signal);
      }
    }
    if (cat) for await (const point of index.elements(cat.open + 1, cat.end, ["pt"])) {
      const id = await pointIndex(point), label = await retainText(point, ["v"]);
      if (line || area || doughnut) {
        categories = Math.max(categories, id + 1);
        if (series.count === 0) await categoryLabels.add([id, label.position, label.size]);
      }
      await labels.set(BigInt(id) * 2n, BigInt(label.position)); await labels.set(BigInt(id) * 2n + 1n, BigInt(label.size));
    }
    const first = points.count, ordered = new IntegerTable(storage), cached = new SlideRecords(storage, 5);
    if (values) for await (const point of index.elements(values.open + 1, values.end, ["pt"])) {
      const id = await pointIndex(point), value = await child(point, "v"), raw = value && await scalar(value.body), number = doughnut && !raw?.trim() ? 0 : Number(raw);
      if ((line || scatter) && !raw?.trim()) continue;
      if (area && !raw?.trim()) { categories = Math.max(categories, id + 1); continue; }
      if ((!doughnut && !raw?.trim()) || !Number.isFinite(number)) throw new Error("Invalid PPTX chart value");
      const position = Number(await labels.get(BigInt(id) * 2n) ?? 0n), size = Number(await labels.get(BigInt(id) * 2n + 1n) ?? 0n);
      const pointFill = Number(await overrides.get(BigInt(id)) ?? BigInt(seriesFill));
      if (scatter) {
        const record = await xIndices.get(BigInt(id));
        if (record === undefined) continue;
        const [x] = await xValues.get(Number(record));
        // Scatter has no category label: retain its symbol in that record slot.
        const symbol = Number(await markerOverrides.get(BigInt(id)) ?? BigInt(seriesMarker));
        await points.add([x!, number, symbol, 0, pointFill]);
        xMinimum = Math.min(xMinimum, x!); xMaximum = Math.max(xMaximum, x!);
        if (x! > 0) xPositiveMinimum = Math.min(xPositiveMinimum, x!);
      } else if (line || area || pie) {
        await ordered.set(BigInt(id), BigInt(cached.count));
        await cached.add([id, number, position, size, pointFill]);
      } else await points.add([id, number, position, size, pointFill]);
      categories = Math.max(categories, id + 1); minimum = Math.min(minimum, number); maximum = Math.max(maximum, number);
      if (number > 0) positiveMinimum = Math.min(positiveMinimum, number);
    }
    // Missing doughnut values contribute no angle, but retain their category/color.
    if (doughnut) for (let row = 0; row < categoryLabels.count; row++) {
      const [id, position, size] = await categoryLabels.get(row);
      if (await ordered.get(BigInt(id!)) === undefined) {
        await ordered.set(BigInt(id!), BigInt(cached.count));
        await cached.add([id!, 0, position!, size!, Number(await overrides.get(BigInt(id!)) ?? BigInt(seriesFill))]);
      }
      await yieldTurn(signal);
    }
    if (line || area || pie) for await (const [, record] of ordered.entries()) {
      await points.add(await cached.get(Number(record)));
      await yieldTurn(signal);
    }
    if (points.count === first) throw new Error("Missing cached PPTX chart values");
    const label = tx ? await retainText(tx, ["v"]) : { position: 0, size: 0 };
    await series.add([first, points.count - first, label.position, label.size, seriesFill, markerSize]);
  }
  if (pie && series.count > 1) throw new Error("Unsupported PPTX pie chart with multiple series");
  if (!series.count) throw new Error("Missing PPTX chart series");
  // Sparse category state stays in paged storage: scale, scaled total, positive
  // stack, negative stack. Scaling before summation avoids finite-value overflow.
  const stacks = new IntegerTable(storage);
  if (stacked) {
    minimum = 0; maximum = 0;
    for (let point = 0; point < points.count; point++) {
      const [id, value] = await points.get(point), key = BigInt(id!);
      let position = await stacks.get(key);
      if (position === undefined) {
        position = BigInt(storage.allocate(32));
        await storage.write(Number(position), new Uint8Array(32));
        await stacks.set(key, position);
      }
      const bytes = await storage.read(Number(position), 32), state = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
      const scale = state.getFloat64(0), nextScale = Math.max(scale, Math.abs(value!));
      state.setFloat64(8, nextScale ? state.getFloat64(8) * (scale / nextScale) + Math.abs(value!) / nextScale : 0);
      state.setFloat64(0, nextScale);
      if (percent) { minimum = Math.min(minimum, value! < 0 ? -1 : 0); maximum = 1; }
      else {
        const offset = value! < 0 ? 24 : 16, total = state.getFloat64(offset) + value!;
        state.setFloat64(offset, total);
        minimum = Math.min(minimum, total); maximum = Math.max(maximum, total);
      }
      await storage.write(Number(position), bytes);
      await yieldTurn(signal);
    }
    for await (const [, position] of stacks.entries()) {
      await storage.write(Number(position) + 16, new Uint8Array(16));
      await yieldTurn(signal);
    }
  }
  const title = await child(chart, "title"), titleText = title ? await retainText(title, ["t", "v"]) : undefined;
  const automaticTitle = !title && series.count === 1 && !["1", "true"].includes(await property(chart, "autoTitleDeleted") ?? "0");
  const textProperties = space && await child(space, "txPr"), paragraph = textProperties && await child(textProperties, "p"),
    paragraphProperties = paragraph && await child(paragraph, "pPr"), defaults = paragraphProperties && await child(paragraphProperties, "defRPr");
  const latin = defaults && await child(defaults, "latin");
  const face = (latin && await scalar(await index.attribute(latin, "typeface"), true)) || "+mn-lt";
  // Chart labels inherit the selected theme's minor face; direct faces override it.
  const name = face === "+mn-lt" ? themeFonts.minor : face === "+mj-lt" ? themeFonts.major : face;
  const family = docxRunFont(name || undefined) ?? "Helvetica";
  const boldText = defaults && ["1", "true"].includes(await scalar(await index.attribute(defaults, "b"), true) ?? "");
  const italic = !!defaults && ["1", "true"].includes(await scalar(await index.attribute(defaults, "i"), true) ?? "");
  const explicitSize = defaults && await scalar(await index.attribute(defaults, "sz"), true);
  const fontSize = explicitSize === undefined ? Math.min(18, frame.width / 24, frame.height / 12) : Number(explicitSize) / 100;
  if (!Number.isFinite(fontSize) || fontSize <= 0 || fontSize > 4000) throw new Error("Invalid PPTX chart font size");
  // LibreOffice allocates pies with a fixed 3.5mm inset, without axis-label margins.
  const padding = pie ? 350 * 72 / 2540 : fontSize * 0.6;
  const legend = await child(chart, "legend"), legendPosition = legend && await child(legend, "legendPos");
  // A present legend defaults to right when legendPos or its val is omitted.
  const legendValue = legend && ((legendPosition && await scalar(await index.attribute(legendPosition, "val"), true)) ?? "r");
  const legendRight = legendValue === "r", legendBottom = legendValue === "b";
  const legendCount = legend ? (pie ? points.count : series.count) : 0;
  // VLegend sizes filled keys at 60% of the font and centers them on the text line.
  const keySize = fontSize * 0.6, keyWidth = line ? fontSize : keySize;
  const keyRise = docxFontAscent(fontSize, !!boldText, italic, family)
    - (docxFontHeight(fontSize, !!boldText, italic, family) + keySize) / 2;
  const legendEntries = new SlideRecords(storage, 4), legendLines = new SlideRecords(storage, 2);
  const availableWidth = frame.width - padding * 2;
  const lineHeight = pptxFontLineHeight(fontSize, !!boldText, italic, family);
  // VLegend separates text boxes by max(1mm, 20% of the font), in 1/100 mm.
  const rowGap = Math.floor(Math.max(100, fontSize * 2540 / 72 * 0.2)) * 72 / 2540;
  const maximumTextWidth = legendRight ? availableWidth * 0.3 : availableWidth - keyWidth - fontSize;
  let legendWidth = 0, legendX = 0, rowTop = 0, rowHeight = 0;
  for (let entry = 0; entry < legendCount; entry++) {
    const [, , position, size] = await (pie ? points : series).get(entry);
    const words = new SlideRecords(storage, 4), decoder = new TextDecoder("utf-8", {ignoreBOM: true}), encoder = new TextEncoder();
    let offset = 0, start = 0, bytes = 0, wordWidth = 0, gap = 0, precedingGap = 0;
    const finishWord = async () => {
      if (bytes) await words.add([position! + start, bytes, wordWidth, precedingGap]);
      bytes = 0; wordWidth = 0;
    };
    const scan = async (text: string) => {
      for (const character of text) {
        const length = encoder.encode(character).length, advance = docxRunWidth(character, fontSize, !!boldText, italic, family);
        if (!character.trim()) {
          await finishWord();
          gap = character === "\n" || gap < 0 ? -1 : gap + advance;
        } else {
          // Retain oversized words in bounded pieces, so even an unbroken label wraps.
          if (bytes && wordWidth + advance > maximumTextWidth) await finishWord();
          if (!bytes) { start = offset; precedingGap = gap; gap = 0; }
          bytes += length; wordWidth += advance;
        }
        offset += length;
      }
    };
    for (let offset = 0; offset < size!; offset += 4096) {
      await scan(decoder.decode(await storage.read(position! + offset, Math.min(4096, size! - offset)), {stream: true}));
      await yieldTurn(signal);
    }
    await scan(decoder.decode()); await finishWord();
    const first = legendLines.count;
    let lineStart = position!, lineEnd = position!, textWidth = 0, lineWidth = 0;
    for (let word = 0; word < words.count; word++) {
      const [start, length, width, gap] = await words.get(word);
      if (lineEnd > lineStart && (gap! < 0 || lineWidth + gap! + width! > maximumTextWidth)) {
        await legendLines.add([lineStart, lineEnd - lineStart]);
        textWidth = Math.max(textWidth, lineWidth); lineWidth = 0; lineStart = lineEnd;
      }
      if (lineEnd === lineStart) lineStart = start!;
      else lineWidth += gap!;
      lineEnd = start! + length!; lineWidth += width!;
      await yieldTurn(signal);
    }
    await legendLines.add([lineStart, lineEnd - lineStart]);
    textWidth = Math.max(textWidth, lineWidth);
    const count = legendLines.count - first, entryWidth = textWidth + keyWidth + fontSize;
    if (entry && (!legendBottom || legendX + entryWidth > availableWidth)) {
      rowTop += rowHeight + rowGap; rowHeight = 0; legendX = 0;
    }
    await legendEntries.add([legendX, rowTop, first, count]);
    rowHeight = Math.max(rowHeight, count * lineHeight);
    if (legendBottom) legendX += entryWidth;
    legendWidth = Math.max(legendWidth, legendBottom ? legendX : entryWidth);
    await yieldTurn(signal);
  }
  const legendExtent = legendCount ? rowTop + rowHeight + rowGap : 0;
  const legendHeight = legendRight ? 0 : legendExtent;
  let left = frame.x + (pie ? padding : fontSize * 2), bottom = frame.y + (pie ? padding : fontSize * 1.8) + legendHeight;
  let width = frame.width - (pie ? padding : fontSize * 2) - padding - (legendRight ? legendWidth + padding : 0),
    height = frame.height - (pie ? padding : fontSize * 1.8) - legendHeight - (title || automaticTitle ? fontSize * 2.6 : padding);
  const axisLabelInset = left - frame.x - padding;
  const layout = await child(plot, "layout"), manual = layout && await child(layout, "manualLayout");
  let outerLayout = false, innerLayout = false;
  const target = manual && (await property(manual, "layoutTarget") ?? "outer");
  if (manual && (target === "inner" || (scatter && target === "outer"))) {
    // DrawingML positions are measured from the chart's top-left; PDF uses
    // bottom-left. Outer rectangles reserve their label margins below.
    let x = left - frame.x, y = frame.height - (bottom - frame.y) - height;
    let manualWidth = width, manualHeight = height, factorPosition = false;
    for (const name of ["x", "y", "w", "h"] as const) {
      const authored = await property(manual, name);
      if (authored === undefined) continue;
      const value = Number(authored), mode = await property(manual, `${name}Mode`) ?? "factor";
      if (!authored.trim() || !Number.isFinite(value) || !["edge", "factor"].includes(mode))
        throw new Error("Invalid PPTX chart layout");
      const extent = value * (name === "x" || name === "w" ? frame.width : frame.height);
      if ((name === "x" || name === "y") && mode === "factor") factorPosition = true;
      if (name === "x") x = extent;
      else if (name === "y") y = extent;
      else if (name === "w") manualWidth = extent - (mode === "edge" ? x : 0);
      else manualHeight = extent - (mode === "edge" ? y : 0);
    }
    if (![x, y, manualWidth, manualHeight].every(Number.isFinite)) throw new Error("Invalid PPTX chart layout");
    // LibreOffice ignores the entire manual rectangle for factor positions.
    // Validate authored numbers above even when falling back to automatic.
    if (!factorPosition) {
      outerLayout = target === "outer";
      innerLayout = target === "inner";
      left = frame.x + x;
      bottom = frame.y + frame.height - y - manualHeight;
      width = manualWidth; height = manualHeight;
      if (![left, bottom].every(Number.isFinite)) throw new Error("Invalid PPTX chart layout");
    }
  }
  const legendPoint = async (entry: number) => {
    const [x, top] = await legendEntries.get(entry);
    return legendRight
      ? { x: left + width + padding, y: bottom + (height + legendExtent) / 2 - lineHeight - rowGap - top! }
      : { x: legendBottom ? frame.x + (frame.width - legendWidth) / 2 + x! : left,
        y: frame.y + padding + legendExtent - lineHeight - rowGap - top! };
  };
  if (width <= 0 || height <= 0) throw new Error("Invalid PPTX chart layout");
  const n = formatPdfNumber;
  const label = async (span: SofficeSnapshot | string, x: number, y: number, size = fontSize, center = false, bold = false) => {
    const chunks = async function* () {
      if (typeof span === "string") { yield span; return; }
      const decoder = new TextDecoder();
      for (let offset = 0; offset < span.size; offset += 4096) {
        signal.throwIfAborted();
        yield decoder.decode(await storage.read(span.position + offset, Math.min(4096, span.size - offset)), { stream: true });
      }
      yield decoder.decode();
    };
    bold ||= !!boldText;
    let advance = 0;
    if (center) for await (const text of chunks()) for (const character of text) advance += docxRunWidth(character, size, bold, italic, family);
    await pdf.append(`BT\n0 Tr\n0 0 0 rg\n1 0 0 1 ${n(x - advance / 2)} ${n(y)} Tm\n`);
    for await (const text of chunks()) await pdf.text(text, bold, size, italic, family);
    await pdf.append("ET\n");
  };
  const legendLabel = async (entry: number, x: number, y: number) => {
    const [, , first, count] = await legendEntries.get(entry);
    for (let row = 0; row < count!; row++) {
      const [position, size] = await legendLines.get(first! + row);
      await label({position: position!, size: size!}, x, y - row * lineHeight);
      await yieldTurn(signal);
    }
  };
  await pdf.append(`q\n${n(frame.x)} ${n(frame.y)} ${n(frame.width)} ${n(frame.height)} re W n\n`);
  if (titleText?.size || automaticTitle) {
    const [, , position, size] = await series.get(0);
    await label(titleText?.size ? titleText : { position: position!, size: size! }, frame.x + frame.width / 2,
      frame.y + frame.height - fontSize * 1.6, fontSize * 1.2, true, true);
  }
  const palette = ["0.267 0.447 0.769", "0.929 0.490 0.192", "0.647 0.647 0.647", "1 0.753 0"];
  if (pie) {
    const accents = await themeAccents();
    const entry = await child(pie, "ser"), labels = (entry && await child(entry, "dLbls")) ?? await child(pie, "dLbls");
    const show = async (name: string) => labels && ["1", "true"].includes(await property(labels, name) ?? "0");
    const showValue = await show("showVal"), showCategory = await show("showCatName"), showPercent = await show("showPercent");
    const rotation = Number(await property(pie, "firstSliceAng") ?? 0);
    if (!Number.isFinite(rotation) || rotation < 0 || rotation > 360) throw new Error("Invalid PPTX pie angle");
    const hole = doughnut ? Number(await property(doughnut, "holeSize") ?? 10) : 0;
    if (doughnut && (!Number.isInteger(hole) || hole < 10 || hole > 90)) throw new Error("Invalid PPTX doughnut hole size");
    const cx = left + width / 2, cy = bottom + height / 2, radius = Math.min(width, height) / 2;
    // Normalize before summing so large finite values cannot overflow the total.
    const scale = Math.max(Math.abs(minimum), maximum);
    let total = 0;
    for (let point = 0; point < points.count; point++) {
      total += scale ? Math.abs((await points.get(point))[1]!) / scale : 0;
      await yieldTurn(signal);
    }
    let angle = Math.PI / 2 - rotation * Math.PI / 180;
    for (let point = 0; point < points.count; point++) {
      const [id, value, position, size, pointFill] = await points.get(point);
      const fill = pointFill! >= 0 ? pointFill! : accents[id! % accents.length];
      const color = fill === undefined ? palette[id! % palette.length]! : [16,8,0].map(shift => n((fill >> shift & 255)/255)).join(" ");
      const fraction = total ? Math.abs(value!) / scale / total : 0, sweep = fraction * 2 * Math.PI;
      if (sweep > 0) {
        await pdf.append(`${color} rg\n${n(cx + radius * hole / 100 * Math.cos(angle))} ${n(cy + radius * hole / 100 * Math.sin(angle))} m ${n(cx + radius * Math.cos(angle))} ${n(cy + radius * Math.sin(angle))} l\n`);
        // At most four cubic segments per arc; no chart-sized path allocation.
        const segments = Math.ceil(sweep / (Math.PI / 2)), delta = -sweep / segments;
        for (let segment = 0; segment < segments; segment++) {
          const start = angle + segment * delta, end = start + delta, k = 4 / 3 * Math.tan(delta / 4);
          await pdf.append(`${n(cx + radius * (Math.cos(start) - k * Math.sin(start)))} ${n(cy + radius * (Math.sin(start) + k * Math.cos(start)))} ${n(cx + radius * (Math.cos(end) + k * Math.sin(end)))} ${n(cy + radius * (Math.sin(end) - k * Math.cos(end)))} ${n(cx + radius * Math.cos(end))} ${n(cy + radius * Math.sin(end))} c\n`);
        }
        if (hole) {
          const inner = radius * hole / 100, endAngle = angle - sweep;
          await pdf.append(`${n(cx + inner * Math.cos(endAngle))} ${n(cy + inner * Math.sin(endAngle))} l\n`);
          for (let segment = 0; segment < segments; segment++) {
            const start = endAngle - segment * delta, end = start - delta, k = 4 / 3 * Math.tan(-delta / 4);
            await pdf.append(`${n(cx + inner * (Math.cos(start) - k * Math.sin(start)))} ${n(cy + inner * (Math.sin(start) + k * Math.cos(start)))} ${n(cx + inner * (Math.cos(end) + k * Math.sin(end)))} ${n(cy + inner * (Math.sin(end) - k * Math.cos(end)))} ${n(cx + inner * Math.cos(end))} ${n(cy + inner * Math.sin(end))} c\n`);
          }
        }
        await pdf.append("h f\n");
        const x = cx + radius * (hole ? (1 + hole / 100) / 2 : 0.6) * Math.cos(angle - sweep / 2), y = cy + radius * (hole ? (1 + hole / 100) / 2 : 0.6) * Math.sin(angle - sweep / 2);
        if (showCategory) await label({ position: position!, size: size! }, x, y + fontSize, fontSize, true);
        if (showValue || showPercent) await label([showValue ? String(value) : "", showPercent ? `${Math.round(fraction * 100)}%` : ""].filter(Boolean).join(" "), x, y - fontSize * 0.3, fontSize, true);
      }
      angle -= sweep;
      if (legend) {
        const { x, y } = await legendPoint(point);
        await pdf.append(`${color} rg\n${n(x)} ${n(y + keyRise)} ${n(keySize)} ${n(keySize)} re f\n`);
        await legendLabel(point, x + keyWidth + fontSize / 2, y);
      }
      await yieldTurn(signal);
    }
    await pdf.append("Q\n");
    return;
  }
  const axisNumber = async (parent: OfficeElement | undefined, name: string) => {
    const element = parent && await child(parent, name);
    if (!element) return undefined;
    const raw = await scalar(await index.attribute(element, "val"), true), value = Number(raw);
    if (!raw?.trim() || !Number.isFinite(value)) throw new Error("Invalid PPTX chart scale");
    return value;
  };
  const axisLabel = (value: number) => percent ? `${Number((value * 100).toPrecision(12))}%` : Number(value.toPrecision(12)).toString();
  const mapAxis = async (valueAxis: OfficeElement | undefined, minimum: number, maximum: number, positiveMinimum: number, across: boolean) => {
    const scaling = valueAxis && await child(valueAxis, "scaling");
    const explicitMinimum = await axisNumber(scaling, "min"), explicitMaximum = await axisNumber(scaling, "max");
    const majorUnit = await axisNumber(valueAxis, "majorUnit"), logBase = await axisNumber(scaling, "logBase");
    let low: number, high: number, step: number, first: number, intervals: number;
    if (logBase !== undefined) {
      // DrawingML permits bases 2..1000. Major units on a log axis are exponents.
      if (logBase < 2 || logBase > 1000 || (explicitMinimum !== undefined && explicitMinimum <= 0)
        || (explicitMaximum !== undefined && explicitMaximum <= 0)) throw new Error("Invalid PPTX chart scale");
      const logarithm = (value: number) => {
        const exponent = Math.log(value) / Math.log(logBase), integer = Math.round(exponent);
        return Math.abs(exponent - integer) <= Number.EPSILON * Math.max(1, Math.abs(exponent)) * 4 ? integer : exponent;
      };
      minimum = explicitMinimum ?? Math.min(Number.isFinite(positiveMinimum) ? positiveMinimum : explicitMaximum ?? 1, explicitMaximum ?? Infinity);
      maximum = explicitMaximum ?? Math.max(maximum > 0 ? maximum : minimum * logBase, minimum);
      low = explicitMinimum ?? logBase ** Math.floor(logarithm(minimum));
      high = explicitMaximum ?? logBase ** Math.ceil(logarithm(maximum));
      if (low === high && explicitMaximum === undefined) high *= logBase;
      if (low === high && explicitMinimum === undefined) low /= logBase;
      const logLow = logarithm(low), logHigh = logarithm(high);
      if (!Number.isFinite(logLow) || !Number.isFinite(logHigh) || logHigh <= logLow) throw new Error("Invalid PPTX chart scale");
      step = majorUnit ?? Math.max(1, Math.ceil((logHigh - logLow) / 500));
      first = Math.ceil(logLow / step) * step;
      intervals = (logHigh - first) / step;
    } else {
      minimum = explicitMinimum ?? Math.min(minimum, explicitMaximum ?? minimum);
      maximum = explicitMaximum ?? Math.max(maximum, explicitMinimum ?? maximum);
      let autoMinimum = explicitMinimum === undefined, autoMaximum = explicitMaximum === undefined;
      // Apply the same bounds policy to negative-only data by reflecting its range.
      const negative = minimum < 0 && maximum <= 0;
      if (negative) {
        [minimum, maximum] = [-maximum, -minimum];
        [autoMinimum, autoMaximum] = [autoMaximum, autoMinimum];
      }
      const sourceMinimum = minimum, sourceMaximum = maximum;
      // LibreOffice expands broad Y ranges to zero and narrow ones by half their
      // span. Numeric X axes only round and add room at the data borders.
      if (autoMinimum && minimum > 0 && (!scatter || !across))
        minimum = minimum === maximum || minimum / maximum < 5 / 6 ? 0 : minimum - (maximum - minimum) / 2;
      if (minimum === maximum) {
        if (autoMaximum) maximum = maximum === 0 ? 1 : maximum * 2;
        else if (autoMinimum) minimum = minimum === 0 ? -1 : minimum / 2;
      }
      const range = maximum - minimum || 1, length = across ? width : height;
      // LibreOffice's VCartesianAxis estimates density from axis length / label
      // extent; ScaleAutomatism caps automatic intervals at ten and advances
      // through 1/2/5 when rounded bounds or label extents need more room.
      const capacity = Math.min(10, Math.max(1, Math.floor(length / fontSize)));
      let magnitude = 10 ** Math.floor(Math.log10(range / capacity));
      let normalized = [1, 2, 5, 10].find(value => value * magnitude >= range / capacity) ?? 10;
      if (normalized === 10) { normalized = 1; magnitude *= 10; }
      for (;;) {
        step = majorUnit ?? normalized * magnitude;
        const base = !autoMinimum ? minimum : !autoMaximum ? maximum : 0;
        const lowerSteps = (minimum - base) / step, upperSteps = (maximum - base) / step;
        low = autoMinimum ? base + Math.floor(lowerSteps + Number.EPSILON * Math.max(1, Math.abs(lowerSteps)) * 4) * step : minimum;
        high = maximum;
        if (autoMinimum && !percent && low !== 0 && (high - sourceMinimum) / (high - low) > 20 / 21) low -= step;
        if (autoMaximum && !percent) {
          high = base + Math.ceil(upperSteps - Number.EPSILON * Math.max(1, Math.abs(upperSteps)) * 4) * step;
          if (high !== 0 && (sourceMaximum - low) / (high - low) > 20 / 21) high += step;
        }
        if (negative) [low, high] = [-high, -low];
        first = low; intervals = (high - low) / step;
        if (majorUnit !== undefined || !Number.isFinite(intervals) || !Number.isFinite(step) || step <= 0) break;
        const count = Math.floor(intervals + Number.EPSILON * Math.max(1, Math.abs(intervals)) * 4);
        let extent = fontSize;
        if (across && count <= 10) {
          extent = 0;
          for (let tick = 0; tick <= count; tick++) {
            let advance = 0;
            for (const character of axisLabel(Math.min(high, first + tick * step)))
              advance += docxRunWidth(character, fontSize, !!boldText, italic, family);
            extent = Math.max(extent, advance);
          }
        }
        if (count <= 10 && (count < 1 || length / intervals >= extent)) break;
        if (normalized >= 5) { normalized = 1; magnitude *= 10; }
        else normalized = normalized === 1 ? 2 : 5;
        await yieldTurn(signal);
      }
    }
    const axis = createAxisMap({ scale: logBase === undefined ? "linear" : "logarithmic", minimum: low, maximum: high, offset: across ? left : bottom, length: across ? width : height, inverted: !!scaling && await property(scaling, "orientation") === "maxMin" });
    // Bound work for manual intervals, as LibreOffice does for manual increments.
    if (!axis.valid || !Number.isFinite(step) || step <= 0 || !Number.isFinite(intervals) || intervals > 500
      || (logBase === undefined && !Number.isFinite(high - low)) || !Number.isFinite(axis.toView(low)) || !Number.isFinite(axis.toView(high)))
      throw new Error("Invalid PPTX chart scale");
    const crosses = valueAxis && await property(valueAxis, "crosses"), crossesAt = await axisNumber(valueAxis, "crossesAt");
    const majorTickMark = valueAxis && await property(valueAxis, "majorTickMark");
    return { axis, low, high, step, first, logBase, intervals, crosses, crossesAt, majorTickMark };
  };
  // Outer layout includes the labels and the 1.5mm ticks plus 1mm text gap.
  const axisTextGap = 2.5 * 72 / 25.4;
  const axisTextAscent = Math.round(docxFontAscent(fontSize, !!boldText, italic, family) * 96 / 72) * 72 / 96;
  const axisTextWidth = (value: number) => docxRunWidth(axisLabel(value), fontSize, !!boldText, italic, family);
  type ChartScale = Awaited<ReturnType<typeof mapAxis>>;
  const axisPosition = ({ crosses, crossesAt }: ChartScale, across: boolean, perpendicular?: ChartScale) => {
    let crossing = across ? bottom : left, side = -1;
    if (perpendicular) {
      // An axis owns its crossing setting, expressed on the perpendicular scale.
      const { axis: other, low, high } = perpendicular;
      crossing = other.toView(Math.max(low, Math.min(high, crossesAt ?? (crosses === "min" ? low : crosses === "max" ? high : 0))));
      side = (crossesAt === undefined && crosses === "max" ? 1 : -1) * (other.toView(low) > other.toView(high) ? -1 : 1);
    }
    return { crossing, side };
  };
  const axisLabelBox = (value: number, position: number, crossing: number, side: number, across: boolean) => {
    const width = axisTextWidth(value);
    return { x: across ? position - width / 2 : crossing + (side < 0 ? -axisTextGap - width : axisTextGap),
      y: across ? crossing + (side < 0 ? -axisTextGap - lineHeight : axisTextGap) : position - lineHeight / 2,
      width, height: lineHeight };
  };
  const renderAxis = async (scale: ChartScale, across: boolean, perpendicular?: ChartScale, labelStride = 1) => {
    const { axis, high, step, first, logBase, intervals, majorTickMark } = scale;
    const { crossing, side } = axisPosition(scale, across, perpendicular);
    for (let tick = 0, count = Math.floor(intervals + Number.EPSILON * Math.max(1, Math.abs(intervals)) * 4); tick <= count; tick++) {
      await yieldTurn(signal);
      const increment = first + tick * step, value = Math.min(high, logBase === undefined ? increment : logBase ** increment), y = axis.toView(value);
      if (perpendicular && ["in", "out", "cross"].includes(majorTickMark ?? "")) {
        // LibreOffice's major ticks extend 1.5mm from the axis.
        const length = side * 1.5 * 72 / 25.4;
        const start = crossing - (majorTickMark === "out" ? 0 : length), end = crossing + (majorTickMark === "in" ? 0 : length);
        await pdf.append(across
          ? `0 0 0 RG\n0.5 w\n${n(y)} ${n(start)} m ${n(y)} ${n(end)} l S\n`
          : `0 0 0 RG\n0.5 w\n${n(start)} ${n(y)} m ${n(end)} ${n(y)} l S\n`);
      }
      await pdf.append(across
        ? `0.8 0.8 0.8 RG\n0.5 w\n${n(y)} ${n(bottom)} m ${n(y)} ${n(bottom + height)} l S\n`
        : `0.8 0.8 0.8 RG\n0.5 w\n${n(left)} ${n(y)} m ${n(left + width)} ${n(y)} l S\n`);
      if (tick % labelStride !== 0) continue;
      if (outerLayout) {
        const box = axisLabelBox(value, y, crossing, side, across);
        await label(axisLabel(value), box.x, box.y + box.height - axisTextAscent);
      } else if (across) await label(axisLabel(value), y, crossing + fontSize * (side < 0 ? -1.3 : 0.6), fontSize, true);
      else await label(axisLabel(value), crossing + (side < 0 ? -axisLabelInset : fontSize * 0.4), y - fontSize * 0.3);
    }
    if (scatter) await pdf.append(across
      ? `0 0 0 RG\n0.5 w\n${n(left)} ${n(crossing)} m ${n(left + width)} ${n(crossing)} l S\n`
      : `0 0 0 RG\n0.5 w\n${n(crossing)} ${n(bottom)} m ${n(crossing)} ${n(bottom + height)} l S\n`);
  };
  let valueAxis = await child(plot, "valAx"), xAxis: OfficeElement | undefined;
  if (scatter) {
    // The plot's axis references define x then y, independent of XML axis order.
    const ids: string[] = [];
    for await (const id of index.elements(scatter.open + 1, scatter.end, ["axId"], true)) {
      if (ids.length === 2) throw new Error("Invalid PPTX scatter axes");
      ids.push(await scalar(await index.attribute(id, "val"), true) ?? "");
    }
    if (ids.length !== 2) throw new Error("Invalid PPTX scatter axes");
    valueAxis = undefined;
    for await (const candidate of index.elements(plot.open + 1, plot.end, ["valAx"], true)) {
      const id = await property(candidate, "axId");
      if (id === ids[0]) xAxis = candidate;
      if (id === ids[1]) valueAxis = candidate;
    }
    if (!xAxis || !valueAxis) throw new Error("Invalid PPTX scatter axes");
  }
  let yScale = await mapAxis(valueAxis, minimum, maximum, positiveMinimum, horizontal);
  let xScale = scatter ? await mapAxis(xAxis, xMinimum, xMaximum, xPositiveMinimum, true) : undefined;
  let xLabelStride = 1, yLabelStride = 1;
  if ((outerLayout || innerLayout) && xScale) {
    const outerLeft = left, outerBottom = bottom, outerRight = left + width, outerTop = bottom + height;
    const collisionHeight = docxFontBoundingHeight(fontSize, !!boldText, italic, family);
    // Outer layouts reserve all labels first, then reclaim skipped-label space.
    // Inner layouts only find the overlap rhythm, keeping the authored plot.
    for (let pass = 0; pass < 3; pass++) {
      let minX = left, maxX = left + width, minY = bottom, maxY = bottom + height;
      for (const across of [false, true]) {
        const scale = across ? xScale : yScale, perpendicular = across ? yScale : xScale;
        const { axis, high, first, step, logBase, intervals } = scale;
        const { crossing, side } = axisPosition(scale, across, perpendicular);
        const count = Math.floor(intervals + Number.EPSILON * Math.max(1, Math.abs(intervals)) * 4);
        let stride = across ? xLabelStride : yLabelStride;
        // At most 501 ticks are admitted by mapAxis. A rhythm beyond the last
        // tick leaves one label, so both scanning and retry work stay bounded.
        for (;;) {
          let previous: { position: number; extent: number } | undefined, overlap = false;
          for (let tick = 0; tick <= count; tick += stride) {
            await yieldTurn(signal);
            const increment = first + tick * step, value = Math.min(high, logBase === undefined ? increment : logBase ** increment);
            const position = axis.toView(value), extent = across ? axisTextWidth(value) : collisionHeight;
            if ((innerLayout || pass) && previous && Math.abs(position - previous.position) < (extent + previous.extent) / 2) {
              overlap = true; break;
            }
            previous = { position, extent };
          }
          if (!overlap) break;
          stride++;
        }
        if (across) xLabelStride = stride; else yLabelStride = stride;
        if (innerLayout) continue;
        for (let tick = 0; tick <= count; tick += stride) {
          const increment = first + tick * step, value = Math.min(high, logBase === undefined ? increment : logBase ** increment);
          const box = axisLabelBox(value, axis.toView(value), crossing, side, across);
          minX = Math.min(minX, box.x); maxX = Math.max(maxX, box.x + box.width);
          minY = Math.min(minY, box.y); maxY = Math.max(maxY, box.y + box.height);
          await yieldTurn(signal);
        }
      }
      if (innerLayout) break;
      const leftInset = left - minX, rightInset = maxX - left - width;
      const bottomInset = bottom - minY, topInset = maxY - bottom - height;
      left = outerLeft + leftInset; bottom = outerBottom + bottomInset;
      width = outerRight - left - rightInset; height = outerTop - bottom - topInset;
      if (width <= 0 || height <= 0) throw new Error("Invalid PPTX chart layout");
      yScale = await mapAxis(valueAxis, minimum, maximum, positiveMinimum, horizontal);
      xScale = await mapAxis(xAxis, xMinimum, xMaximum, xPositiveMinimum, true);
    }
  }
  // Crossing axes can place adjacent labels beyond the frame's old margins.
  // Keep the plot geometry and data clip unchanged while exposing those labels.
  if (scatter) await pdf.append("Q\nq\n");
  await renderAxis(yScale, horizontal, xScale, yLabelStride);
  if (xScale) await renderAxis(xScale, true, yScale, xLabelStride);
  if (scatter) await pdf.append(`Q\nq\n${n(frame.x)} ${n(frame.y)} ${n(frame.width)} ${n(frame.height)} re W n\n`);
  const { axis, low, high } = yScale, xMap = xScale?.axis;
  const gap = Number(await property(data, "gapWidth") ?? 150);
  if (!Number.isFinite(gap) || gap < 0 || gap > 500) throw new Error("Invalid PPTX chart gap width");
  const slot = (horizontal ? height : width) / categories, barWidth = slot / ((stacked ? 1 : series.count) + gap / 100);
  const onTicks = area && await property(valueAxis ?? plot, "crossBetween") !== "between" && categories > 1;
  const categorySlot = onTicks ? width / (categories - 1) : slot;
  const categoryX = (id: number) => left + (id + (onTicks ? 0 : 0.5)) * categorySlot;
  const accents = area || (bars && !horizontal) ? await themeAccents() : [];
  const color = (fill: number, row: number) => {
    if (fill < 0) fill = accents[row % accents.length] ?? -1;
    return fill < 0 ? palette[row % palette.length]! : [16, 8, 0].map(shift => n((fill >> shift & 255) / 255)).join(" ");
  };
  if (line || area) for (let row = 0; row < categoryLabels.count; row++) {
    const [id, position, size] = await categoryLabels.get(row);
    await label({ position: position!, size: size! }, categoryX(id!), bottom - fontSize * 1.3, fontSize, true);
    await yieldTurn(signal);
  }
  for (let entry = 0; entry < series.count; entry++) {
    // Ordinary areas overlap with the first series in front.
    const row = area ? series.count - entry - 1 : entry;
    let previous: { id: number; x: number; y: number } | undefined;
    const [first, count, , , seriesFill, markerSize] = await series.get(row),
      seriesColor = line ? palette[row % palette.length]! : color(seriesFill!, row);
    const base = axis.baseline(), missing = axis.isFinite(0) ? axis.toView(0) : base;
    if (area) await pdf.append(`q\n${n(left)} ${n(bottom)} ${n(width)} ${n(height)} re W n\n${seriesColor} rg\n${n(categoryX(0))} ${n(base)} m\n`);
    for (let point = first!; point < first! + count!; point++) {
      const [id, value, labelPosition, labelSize, pointFill] = await points.get(point);
      let end = value!, start = 0;
      if (stacked) {
        const position = Number(await stacks.get(BigInt(id!))), bytes = await storage.read(position, 32);
        const state = new DataView(bytes.buffer, bytes.byteOffset, bytes.length), offset = value! < 0 ? 24 : 16;
        const total = state.getFloat64(8), scale = state.getFloat64(0);
        start = state.getFloat64(offset);
        end = start + (percent ? (total ? value! / scale / total : 0) : value!);
        state.setFloat64(offset, end);
        await storage.write(position, bytes);
      }
      if ((!area && !axis.isFinite(end)) || (xMap && !xMap.isFinite(id!))) {
        previous = undefined;
        await yieldTurn(signal);
        continue;
      }
      const y = area && !axis.isFinite(end) ? axis.baseline() : axis.toView(line || area || scatter ? end : Math.max(low, Math.min(high, end)));
      const base = stacked ? axis.toView(Math.max(low, Math.min(high, start))) : axis.baseline();
      const x = (horizontal ? bottom : left) + id! * slot + (slot - barWidth * (stacked ? 1 : series.count)) / 2 + (stacked ? 0 : row * barWidth);
      if (xMap) {
        const center = xMap.toView(id!), diameter = markerSize!;
        if (labelPosition !== 2) {
          await pdf.append(`q\n${n(left)} ${n(bottom)} ${n(width)} ${n(height)} re W n\n${color(pointFill!, row)} rg\n`);
          if (labelPosition === 1) {
            const radius = diameter / 2, control = radius * 4 * (Math.sqrt(2) - 1) / 3;
            await pdf.append(`${n(center + radius)} ${n(y)} m\n`);
            // Four bounded cubic arcs preserve the marker's center and diameter.
            for (let quarter = 0; quarter < 4; quarter++) {
              const angle = quarter * Math.PI / 2, end = angle + Math.PI / 2;
              await pdf.append(`${n(center + radius * Math.cos(angle) - control * Math.sin(angle))} ${n(y + radius * Math.sin(angle) + control * Math.cos(angle))} ${n(center + radius * Math.cos(end) + control * Math.sin(end))} ${n(y + radius * Math.sin(end) - control * Math.cos(end))} ${n(center + radius * Math.cos(end))} ${n(y + radius * Math.sin(end))} c\n`);
            }
            await pdf.append("h f\n");
          } else await pdf.append(`${n(center - diameter / 2)} ${n(y - diameter / 2)} ${diameter} ${diameter} re f\n`);
          await pdf.append("Q\n");
        }
      } else if (area) {
        // LibreOffice's AreaChart treats LEAVE_GAP as USE_ZERO. Retain only
        // the ends of a missing run, avoiding work proportional to sparse indices.
        const previousId = previous?.id ?? -1;
        if (id! > previousId + 1) {
          await pdf.append(`${n(categoryX(previousId + 1))} ${n(missing)} l\n`);
          if (id! > previousId + 2) await pdf.append(`${n(categoryX(id! - 1))} ${n(missing)} l\n`);
        }
        await pdf.append(`${n(categoryX(id!))} ${n(y)} l\n`);
        previous = { id: id!, x: categoryX(id!), y };
      } else if (line) {
        const center = left + (id! + 0.5) * slot;
        if (previous && id === previous.id + 1)
          await pdf.append(`q\n${n(left)} ${n(bottom)} ${n(width)} ${n(height)} re W n\n${seriesColor} RG\n1.5 w\n${n(previous.x)} ${n(previous.y)} m ${n(center)} ${n(y)} l S\nQ\n`);
        previous = { id: id!, x: center, y };
      } else if (horizontal) {
        await pdf.append(`${color(pointFill!, row)} rg\n${n(Math.min(base, y))} ${n(x)} ${n(Math.abs(y - base))} ${n(barWidth)} re f\n`);
        if (row === 0) await label({ position: labelPosition!, size: labelSize! }, frame.x + padding,
          bottom + (id! + 0.5) * slot - fontSize * 0.3);
      } else {
        await pdf.append(`${color(pointFill!, row)} rg\n${n(x)} ${n(Math.min(base, y))} ${n(barWidth)} ${n(Math.abs(y - base))} re f\n`);
        if (row === 0) await label({ position: labelPosition!, size: labelSize! }, left + (id! + 0.5) * slot, bottom - fontSize * 1.3, fontSize, true);
      }
      await yieldTurn(signal);
    }
    if (area) {
      if (previous!.id < categories - 1) await pdf.append(`${n(categoryX(previous!.id + 1))} ${n(missing)} l\n${n(categoryX(categories - 1))} ${n(missing)} l\n`);
      await pdf.append(`${n(categoryX(categories - 1))} ${n(base)} l h f\nQ\n`);
    }
    if (legend) {
      const { x, y } = await legendPoint(row);
      if (line) await pdf.append(`${seriesColor} RG\n1.5 w\n${n(x)} ${n(y + fontSize / 2)} m ${n(x + fontSize)} ${n(y + fontSize / 2)} l S\n`);
      else await pdf.append(`${seriesColor} rg\n${n(x)} ${n(y + keyRise)} ${n(keySize)} ${n(keySize)} re f\n`);
      await legendLabel(row, x + keyWidth + fontSize / 2, y);
    }
  }
  await pdf.append("Q\n");
}
