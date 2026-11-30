import { formatA1, type ImportedValue, type UnsupportedRecord } from "@poe-code/spreadsheet-ast";
import { SsconvertError, type CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { biffRecord, type BiffRecordSequence } from "./biff-record-storage.js";
import type { BiffRecord } from "./biff-binary.js";

/** BIFF8 standard line charts. Other chart families remain explicitly unsupported. */
export async function readBiffChart(records: readonly BiffRecord[] | BiffRecordSequence,
  sheets: readonly (string | readonly [string, string] | undefined)[], palette: readonly string[], context: CapabilityContext): Promise<UnsupportedRecord> {
  const unsupported = (): never => { throw new SsconvertError("unsupported-feature", "Unsupported BIFF chart: chart content cannot be preserved during conversion"); };
  const c = "http://schemas.openxmlformats.org/drawingml/2006/chart", a = "http://schemas.openxmlformats.org/drawingml/2006/main";
  let nodes = 0;
  const node = (name: string, attributes: Record<string, string | number> = {}, children: ImportedValue[] = [], text = "", namespace = c): ImportedValue => {
    context.signal.throwIfAborted();
    if (++nodes > (context.limits.workbookNodes ?? Infinity)) throw new SsconvertError("resource-limit", "BIFF chart node limit exceeded");
    return { name, namespace, attributes: Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, String(value)])), children, text };
  };
  const series: { refs: Map<number, string>; label: string }[] = [];
  let current: typeof series[number] | undefined, depth = 0, seriesDepth = -1;
  let plotFrameDepth = -1, plotAreaDepth = -1;
  let plotFill: ImportedValue | undefined;
  let title = "", lastText = "", width = 0, height = 0, line = false, legend = false;
  // Layout, automatic axis/text styling and the cached series table are retained
  // by their semantic equivalents below. Unknown chart records must not disappear.
  const supported = new Set([0x14, 0x15, 0x83, 0x84, 0xa1, 0x33, 0xa0, 0x23e, 0x200, 0x201, 0x203,
    0x1001, 0x1002, 0x1003, 0x1006, 0x1007, 0x100a, 0x100d, 0x1014, 0x1015, 0x1018, 0x101d,
    0x101e, 0x101f, 0x1020, 0x1021, 0x1022, 0x1024, 0x1025, 0x1026, 0x1027, 0x1032, 0x1033,
    0x1034, 0x1035, 0x1041, 0x1044, 0x1045, 0x1046, 0x104f, 0x1051, 0x105f, 0x1060, 0x1062, 0x1064, 0x1065]);
  for (let index = 0; index < records.length; index++) {
    context.signal.throwIfAborted();
    const record = (await biffRecord(records, index))!, d = record.data, op = record.opcode;
    if (!supported.has(op)) unsupported();
    if (op === 0x1033) depth++;
    if (op === 0x1034) {
      if (depth === plotFrameDepth) plotFrameDepth = -1;
      depth--; if (depth === seriesDepth) current = undefined;
      if (depth < plotAreaDepth) plotAreaDepth = -1;
    }
    // PlotArea introduces the following Frame group, not later legend/text frames.
    if (op === 0x1035) plotAreaDepth = depth;
    if (op === 0x1032 && plotAreaDepth === depth) { plotFrameDepth = depth + 1; plotAreaDepth = -1; }
    if (op === 0x100a) {
      const pattern = d.u16(8), flags = d.u16(10);
      // Automatic, patterned and non-plot fills need explicit import semantics.
      if (depth !== plotFrameDepth || pattern > 1 || flags !== 0 || plotFill) unsupported();
      const color = Array.from(d.slice(0, 3), byte => byte.toString(16).padStart(2, "0")).join("").toUpperCase();
      plotFill = pattern === 0 ? node("noFill", {}, [], "", a)
        : node("solidFill", {}, [node("srgbClr", { val: color }, [], "", a)], "", a);
    }
    if (op === 0x1002) { width = d.u32(8) / 65536; height = d.u32(12) / 65536; }
    if (op === 0x1018) { if (line || d.u16(0) !== 0) unsupported(); line = true; }
    if (op === 0x1015) legend = true;
    if (op === 0x1003) {
      if (d.u16(0) !== 1 || d.u16(2) !== 1) unsupported();
      current = { refs: new Map(), label: "" }; series.push(current); seriesDepth = depth;
    }
    if (op === 0x100d) {
      const count = d.u8(2), wide = d.u8(3);
      if (wide > 1) unsupported();
      d.check(4, count * (wide ? 2 : 1)); lastText = "";
      for (let i = 0; i < count; i++) lastText += String.fromCharCode(wide ? d.u16(4 + i * 2) : d.u8(4 + i));
      if (current) current.label = lastText;
    }
    if (op === 0x1027) { if (d.u16(0) !== 1) unsupported(); title = lastText; }
    if (op === 0x1051 && current) {
      const kind = d.u8(0), reference = d.u8(1), length = d.u16(6);
      if (!length && reference <= 1) continue;
      if (reference !== 2 || ![7, 11].includes(length)) unsupported();
      const token = d.u8(8), sheet = sheets[d.u16(9)];
      if (typeof sheet !== "string" || ![0x3a, 0x3b].includes(token)) unsupported();
      const row = d.u16(11), endRow = token === 0x3b ? d.u16(13) : row;
      const col = d.u16(token === 0x3b ? 15 : 13), endCol = token === 0x3b ? d.u16(17) : col;
      if (col > 255 || endCol > 255 || endRow < row || endCol < col) unsupported();
      const cell = (r: number, col: number) => { const ref = formatA1(r, col); const digits = String(r + 1); return "$" + ref.slice(0, -digits.length) + "$" + digits; };
      current.refs.set(kind, "'" + (sheet as string).split("'").join("''") + "'!" + cell(row, col) + (token === 0x3b ? ":" + cell(endRow, endCol) : ""));
    }
    // Manual value scales, stacking, secondary axes and custom series formatting
    // need their own import semantics before we can safely accept them.
    if (op === 0x101f && (d.u16(40) & 31) !== 31) unsupported();
    if (current && op === 0x1007) unsupported();
    if (op === 0x1041 && d.u16(0) !== 0 || op === 0x1006 && d.u16(0) !== 0xffff) unsupported();
  }
  if (!line || !series.length || !width || !height || series.some(s => !s.refs.has(1))) unsupported();
  const colors = palette.slice(24, 32);
  const markers = ["diamond", "square", "triangle", "x", "star", "circle", "plus"];
  const ref = (kind: string, formula: string) => node(kind, {}, [node("f", {}, [], formula)]);
  const plot = node("plotArea", {}, [node("layout"), node("lineChart", {}, [node("grouping", { val: "standard" }),
    ...series.map((s, i) => node("ser", {}, [node("idx", { val: i }), node("order", { val: i }),
      node("tx", {}, s.refs.has(0) ? [ref("strRef", s.refs.get(0)!)] : [node("v", {}, [], s.label)]),
      node("spPr", {}, [node("ln", { w: 12700 }, [node("solidFill", {}, [node("srgbClr", { val: colors[i % colors.length]! }, [], "", a)], "", a)], "", a)]),
      node("marker", {}, [node("symbol", { val: markers[i % markers.length]! }), node("size", { val: 5 })]),
      ...(s.refs.has(2) ? [node("cat", {}, [ref("numRef", s.refs.get(2)!)])] : []),
      node("val", {}, [ref("numRef", s.refs.get(1)!)]), node("smooth", { val: 0 })])),
    node("axId", { val: 1 }), node("axId", { val: 2 })]),
    node("catAx", {}, [node("axId", { val: 1 }), node("scaling", {}, [node("orientation", { val: "minMax" })]), node("axPos", { val: "b" }), node("crossAx", { val: 2 }), node("crosses", { val: "autoZero" })]),
    node("valAx", {}, [node("axId", { val: 2 }), node("scaling", {}, [node("orientation", { val: "minMax" })]), node("axPos", { val: "l" }), node("majorGridlines"), node("crossAx", { val: 1 }), node("crosses", { val: "autoZero" })]),
    ...(plotFill ? [node("spPr", {}, [plotFill])] : [])]);
  const xml = node("chartSpace", {}, [node("chart", {}, [
    ...(title ? [node("title", {}, [node("tx", {}, [node("rich", {}, [node("bodyPr", {}, [], "", a), node("lstStyle", {}, [], "", a), node("p", {}, [node("r", {}, [node("t", {}, [], title, a)], "", a)], "", a)])])])] : []),
    plot, ...(legend ? [node("legend", {}, [node("legendPos", { val: "r" })])] : []), node("plotVisOnly", { val: 1 }),
    // LibreOffice otherwise interprets missing values as zero on XLSX import.
    node("dispBlanksAs", { val: "gap" })])]);
  return { source: "biff", kind: "chart-sheet", disposition: "retained", data: { xml, width, height } };
}
