import { SsconvertError, type CapabilityContext, type RuntimeLimits } from "../contracts.js";
import { DEFAULT_SHEET_SIZE, snapshotWorkbook, type Workbook, type ImportedValue, type CellValue } from "@poe-code/spreadsheet-ast";
import { foldSheetName } from "@poe-code/spreadsheet-ast/case-fold";
import { remapWorkbookSheets } from "../formulas/workbook.js";
import { metadataNode } from "../codecs/xlsx-write-support.js";
import { converterLocale } from "../locale/runtime.js";
import { cellValueFormat } from "./value-format.js";
import { parseFormatSections, selectFormatSection } from "../formatting/sections.js";
import { scanFormat } from "../formatting/numeric.js";

/** Append sheets to the fresh destination without importing source workbook settings. */
export function mergeWorkbookSheets(target: Workbook, incoming: Workbook, limits: RuntimeLimits, context?: CapabilityContext): Workbook {
  context?.signal.throwIfAborted();
  let work = 0;
  const maximumWork = limits.workbookWork ?? limits.inputBytes + limits.cells * 32;
  const charge = () => {
    context?.signal.throwIfAborted();
    if (++work > maximumWork)
      throw new SsconvertError("resource-limit", "ssconvert workbook work limit exceeded");
  };
  if (incoming.detachedSheets?.length)
    throw new SsconvertError("unsupported-feature", "Unsupported ssconvert feature: merge reference records");
  const count = target.sheets.length + incoming.sheets.length;
  let cells = 0;
  for (const book of [target, incoming]) for (const sheet of book.sheets) cells += sheet.cells.length;
  if (count > limits.sheets || cells > limits.cells)
    throw new SsconvertError("resource-limit", "ssconvert workbook storage limit exceeded");
  const names = new Set(target.sheets.map((sheet) => foldSheetName(sheet.name)));
  const ids = new Set(target.sheets.map((sheet) => sheet.id));
  const workbookNames = (incoming.names ?? []).filter(name => name.sheet === undefined)
    .sort((a, b) => {
      charge();
      const left = Array.from(foldSheetName(a.name).normalize("NFKC"), character => character.codePointAt(0)!);
      const right = Array.from(foldSheetName(b.name).normalize("NFKC"), character => character.codePointAt(0)!);
      for (let index = 0; index < Math.min(left.length, right.length); index++)
        if (left[index] !== right[index]) return left[index]! - right[index]!;
      return left.length - right.length;
    });
  for (const name of workbookNames)
    if (target.names?.some(other => { charge(); return other.sheet === undefined && other.name === name.name; })) {
      const spelling = context && converterLocale(context.environment) === "C"
        ? Array.from(name.name, character => character.codePointAt(0)! < 128 ? character : "?").join("") : name.name;
      throw new SsconvertError("invalid-request", `Name conflict during merge: '${spelling}' appears twice at workbook scope.`);
    }
  const appended = incoming.sheets.map((sheet) => {
    let name = sheet.name, id = sheet.id;
    if (names.has(foldSheetName(name))) {
      // workbook_sheet_name_strip_number defaults to 1, then free-name increments.
      let base = name, counter = 1;
      const open = name.lastIndexOf("(");
      const digits = name.slice(open + 1, -1);
      // Native strtoul also accepts the empty suffix as zero: its end pointer
      // already equals the closing parenthesis, which is the only conversion check.
      if (open >= 0 && name.endsWith(")") && Array.from(digits).every((digit) => digit >= "0" && digit <= "9")) {
        const parsed = Number(digits);
        if (Number.isSafeInteger(parsed) && parsed <= 4294967295) { base = name.slice(0, open); counter = parsed; }
      }
      do {
        charge();
        counter = (counter + 1) % 4294967296;
        name = `${base}(${counter})`;
      } while (names.has(foldSheetName(name)));
    }
    names.add(foldSheetName(name));
    let suffix = 0;
    while (ids.has(id)) { charge(); id = `${sheet.id}(${++suffix})`; }
    ids.add(id);
    return { ...sheet, id, name };
  });
  const source1904 = incoming.dateSystem === "1904", target1904 = target.dateSystem === "1904";
  const mergeContext = context ?? { limits, signal: new AbortController().signal, environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
  if (source1904 !== target1904) {
    const host = { context: mergeContext, book: incoming, tick: charge };
    const convert = (value: CellValue): CellValue => {
      if (value.kind !== "number") return value;
      const day = Math.floor(value.value);
      if (!source1904 && day === 60)
        throw new SsconvertError("unsupported-feature", "Cannot merge fictional date 1900-02-29 into the 1904 date system");
      // Before March 1900 the fictitious leap day is absent from the offset.
      const serial = source1904 ? value.value + (day < -1401 ? 1461 : 1462) : value.value - (day < 60 ? 1461 : 1462);
      if (!Number.isFinite(serial))
        throw new SsconvertError("unsupported-feature", "Cannot merge non-finite calendar date");
      return { ...value, value: serial };
    };
    incoming = { ...incoming, sheets: incoming.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell => {
      charge();
      const value = cell.cachedResult ?? cell.value;
      if (value.kind !== "number") return cell;
      const pattern = cell.format && cell.format !== "General" ? cell.format : cellValueFormat(cell) ?? "General";
      const section = selectFormatSection(parseFormatSections(pattern, host), value.value).section;
      const tokens = scanFormat(section.pattern, host).filter(token => !token.literal).map(token => token.text.toLowerCase()).join("");
      const elapsed = tokens.includes("[h") || tokens.includes("[m") || tokens.includes("[s");
      const time = elapsed || tokens.includes("h") || tokens.includes("s") || tokens.includes("am/pm") || tokens.includes("a/p");
      const date = tokens.includes("y") || tokens.includes("d") || tokens.includes("m") && !time;
      if (!date) return cell;
      if (elapsed)
        throw new SsconvertError("unsupported-feature", "Cannot merge a combined calendar-date and elapsed-time format across date systems");
      const { displayedText: ignoredDisplayedText, ...rest } = cell;
      return { ...rest, value: convert(cell.value), ...(cell.cachedResult ? { cachedResult: convert(cell.cachedResult) } : {}) };
    }) })) };
  }
  const rehomed = remapWorkbookSheets(incoming, new Map(incoming.sheets.map((sheet, index) => [sheet.id, { id: appended[index]!.id, name: appended[index]!.name }])),
    mergeContext);
  // Conditional rules use workbook-local indexes into the retained XLSX dxfs table.
  const namespace = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const tables = [target, rehomed].map(book => {
    const record = book.unsupportedRecords?.find(record => record.kind === "dxfs" && metadataNode(record.data, charge)?.namespace === namespace);
    const node = metadataNode(record?.data, charge);
    if (node && (node.name !== "dxfs" || Object.keys(node.attributes).some(key => key !== "count") || node.children.some(child => child.name !== "dxf")))
      throw new SsconvertError("unsupported-feature", "Unsupported XLSX differential style table");
    const data = record?.data as Readonly<Record<string, ImportedValue>> | undefined;
    return { record, data, children: (data?.children ?? []) as readonly ImportedValue[] };
  });
  const sheets = [target, rehomed].flatMap((book, bookIndex) => book.sheets.map(sheet => ({ ...sheet,
    ...(sheet.unsupportedRecords ? { unsupportedRecords: sheet.unsupportedRecords.map(record => {
      if (record.kind !== "conditionalFormatting") return record;
      const node = metadataNode(record.data, charge);
      if (node?.namespace !== namespace) return record;
      const data = record.data as Readonly<Record<string, ImportedValue>>;
      return { ...record, data: { ...data, children: (data.children as readonly ImportedValue[]).map((value, index) => {
        charge();
        const rule = node.children[index]!;
        const id = rule.attributes.dxfId;
        if (id === undefined) return value;
        if (id.trim() === "" || !Number.isInteger(Number(id)) || Number(id) < 0 || Number(id) >= tables[bookIndex]!.children.length)
          throw new SsconvertError("unsupported-feature", "Unsupported XLSX differential style reference");
        return { ...value as Readonly<Record<string, ImportedValue>>, attributes: { ...rule.attributes,
          dxfId: String(Number(id) + (bookIndex === 0 ? 0 : tables[0]!.children.length)) } };
      }) } };
    }) } : {})
  })));
  const differentialStyles = tables.flatMap(table => table.children);
  const differentialTable = tables.find(table => table.record);
  const unsupportedRecords = target.unsupportedRecords?.filter(record => record !== tables[0]!.record) ?? [];
  if (differentialTable) unsupportedRecords.push({ ...differentialTable.record!, data: { ...differentialTable.data,
    attributes: { count: String(differentialStyles.length) }, children: differentialStyles } });
  const size = { rows: DEFAULT_SHEET_SIZE.rows, columns: DEFAULT_SHEET_SIZE.columns };
  for (const sheet of sheets) {
    size.rows = Math.max(size.rows, sheet.size?.rows ?? DEFAULT_SHEET_SIZE.rows);
    size.columns = Math.max(size.columns, sheet.size?.columns ?? DEFAULT_SHEET_SIZE.columns);
  }
  return snapshotWorkbook({ ...target, ...(unsupportedRecords.length ? { unsupportedRecords } : {}), sheets: sheets.map((sheet) => ({ ...sheet, size })),
    ...(target.names?.length || rehomed.names?.length ? { names: [...target.names ?? [], ...rehomed.names ?? []] } : {}),
    ...(target.dependencies?.length || rehomed.dependencies?.length ? { dependencies: [...target.dependencies ?? [], ...rehomed.dependencies ?? []] } : {}),
    ...(sheets[0] === undefined ? {} : { activeSheet: sheets[0].id }) }, limits);
}
