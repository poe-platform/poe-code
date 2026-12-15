import { excelStatisticsImports, odfStatisticsImports } from "./statistics-export-names.js";
import type { FormulaGrammar } from "./ast.js";
import { odfFunctionNames, excelNumericFunctionNames, excelMathImports } from "./function-export-names.js";

const excelBitwiseImports = Object.freeze({
  BITAND: "EXCEL.BITAND", BITOR: "EXCEL.BITOR", BITXOR: "EXCEL.BITXOR",
  BITLSHIFT: "EXCEL.BITLSHIFT", BITRSHIFT: "EXCEL.BITRSHIFT"
});

/** Fixed C-locale conventions from Gnumeric 1.12.61, not host locale guesses. */
export const gnumericGrammar: FormulaGrammar = Object.freeze({
  id: "gnumeric", address: "a1", arguments: ",", arrayColumn: ",", arrayRow: ";",
  intersection: " ", union: ",", sheetSeparator: "!", bracketReferences: false,
  stringEscape: "backslash", leftAssociativePower: false, prefixes: Object.freeze(["="]), functionPrefixes: Object.freeze([]),
  nativeNames: true, singleQuotedStrings: true, quotedErrors: true
});
export const excelGrammar: FormulaGrammar = Object.freeze({ ...gnumericGrammar,
  id: "excel", stringEscape: "double", leftAssociativePower: true, singleQuotedStrings: false, quotedErrors: false, functionPrefixes: Object.freeze(["_XLFN.", "_XLFNODF.", "_XLFNGNUMERIC."]),
  functionPrefixAliases: Object.freeze({ "_XLFN.": Object.freeze({ ...excelStatisticsImports, ...excelBitwiseImports, ...excelMathImports, TEXTAFTER: "EXCEL.TEXTAFTER", TEXTBEFORE: "EXCEL.TEXTBEFORE", ISFORMULA: "EXCEL.ISFORMULA", GAMMA: "EXCEL.GAMMA", PDURATION: "EXCEL.PDURATION", "_XLWS.FILTER": "EXCEL.FILTER", "_XLWS.SORT": "EXCEL.SORT", "ERF.PRECISE": "ERF", "ERFC.PRECISE": "ERFC", "GAMMALN.PRECISE": "EXCEL.GAMMALN.PRECISE" }) }),
  functionAliases: Object.freeze({ TREND: "EXCEL.TREND", GROWTH: "EXCEL.GROWTH", BIN2OCT: "EXCEL.BIN2OCT", XIRR: "EXCEL.XIRR", IF: "EXCEL.IF", IFERROR: "EXCEL.IFERROR", LINEST: "EXCEL.LINEST", AMORLINC: "EXCEL.AMORLINC", NETWORKDAYS: "EXCEL.NETWORKDAYS", EDATE: "EXCEL.EDATE", EOMONTH: "EXCEL.EOMONTH", WORKDAY: "EXCEL.WORKDAY", DAYS360: "EXCEL.DAYS360", DATEDIF: "EXCEL.DATEDIF", SMALL: "EXCEL.SMALL", LARGE: "EXCEL.LARGE", "T.INV": "EXCEL.T.INV", "T.INV.2T": "EXCEL.T.INV.2T", TINV: "EXCEL.T.INV.2T", EXACT: "EXCEL.EXACT", DATE: "EXCEL.DATE", TEXT: "EXCEL.TEXT", LEFT: "EXCEL.LEFT", RIGHT: "EXCEL.RIGHT", MID: "EXCEL.MID", REPLACE: "EXCEL.REPLACE", FIND: "EXCEL.FIND", SEARCH: "EXCEL.SEARCH", SUBSTITUTE: "EXCEL.SUBSTITUTE", TEXTAFTER: "EXCEL.TEXTAFTER", TEXTBEFORE: "EXCEL.TEXTBEFORE", CHAR: "EXCEL.CHAR", LOWER: "EXCEL.LOWER", UPPER: "EXCEL.UPPER", ...excelBitwiseImports, ...excelMathImports, ACCRINTM: "EXCEL.ACCRINTM", YEARFRAC: "EXCEL.YEARFRAC", POWER: "EXCEL.POWER", GCD: "EXCEL.GCD", LCM: "EXCEL.LCM", GAMMA: "EXCEL.GAMMA", GAMMALN: "EXCEL.GAMMALN", "GAMMALN.PRECISE": "EXCEL.GAMMALN.PRECISE", PDURATION: "EXCEL.PDURATION", ADDRESS: "EXCEL.ADDRESS", INDIRECT: "EXCEL.INDIRECT", OFFSET: "EXCEL.OFFSET", INDEX: "EXCEL.INDEX", CELL: "EXCEL.CELL", ISFORMULA: "EXCEL.ISFORMULA", COUNT: "EXCEL.COUNT", STEYX: "EXCEL.STEYX", AVERAGE: "EXCEL.AVERAGE", DMIN: "EXCEL.DMIN", DMAX: "EXCEL.DMAX", DAVERAGE: "EXCEL.DAVERAGE", CONVERT: "EXCEL.CONVERT", MMULT: "EXCEL.MMULT", BESSELI: "EXCEL.BESSELI", BESSELJ: "EXCEL.BESSELJ", BESSELK: "EXCEL.BESSELK", BESSELY: "EXCEL.BESSELY" }),
  functionExportAliases: excelNumericFunctionNames, excelNumericHandlers: true
});
export const odfGrammar: FormulaGrammar = Object.freeze({ ...gnumericGrammar,
  id: "odf", arguments: ";", arrayColumn: ";", arrayRow: "|", intersection: "!", union: "~",
  sheetSeparator: ".", bracketReferences: true, stringEscape: "double", leftAssociativePower: true,
  nativeNames: false, singleQuotedStrings: false, quotedLabels: "openformula", quotedErrors: false,
  absoluteSheetReferences: true, sheetSpans: false,
  functionPrefixAliases: Object.freeze({ "COM.MICROSOFT.": Object.freeze({ ...odfStatisticsImports, SORT: "EXCEL.SORT" }) }),
  functionAliases: Object.freeze({ ...odfStatisticsImports, QUOTIENT: "ODF.QUOTIENT", TIME: "ODF.TIME", PDURATION: "ODF.PDURATION", INDIRECT_XL: "INDIRECT", ADDRESS_XL: "ADDRESS", ERRORTYPE: "ERROR.TYPE", FORMULA: "GET.FORMULA", USDOLLAR: "DOLLAR", SUMPRODUCT: "ODF.SUMPRODUCT" }),
  odfRoundingArguments: true,
  functionExportAliases: odfFunctionNames,
  booleanFunctions: true,
  prefixes: Object.freeze(["of:=", "oooc:=", "="]), functionPrefixes: Object.freeze(["ORG.GNUMERIC.", "COM.MICROSOFT."])
});
/** Internal OpenFormula preserves relative sheets alongside live label anchors. */
export const internalOdfGrammar: FormulaGrammar = Object.freeze({ ...odfGrammar, internalLabels: true, internalNames: true });
export const sylkGrammar: FormulaGrammar = Object.freeze({ ...gnumericGrammar, id: "sylk", address: "r1c1" });
/** INDIRECT rejects invalid axes and mixed cell/whole-axis endpoints accepted by SYLK. */
export const indirectR1C1Grammar: FormulaGrammar = Object.freeze({ ...sylkGrammar, id: "indirect-r1c1" });
/** Native SYLK output quotes strings without escaping; its reader does not invert that operation. */
export const sylkWriterGrammar: FormulaGrammar = Object.freeze({ ...sylkGrammar, id: "sylk-writer", stringEscape: "raw" });
/** Old OpenOffice textual expressions; binary Lotus/BIFF tokens need their own decoder. */
export const legacyOpenOfficeGrammar: FormulaGrammar = Object.freeze({ ...odfGrammar, id: "legacy-openoffice", sheetSeparator: "!",
  quotedLabels: "calc",
  functionArgumentInsertions: Object.freeze({ ADDRESS: Object.freeze({ arity: 4, index: 3, value: Object.freeze({ kind: "number" as const, value: 1 }) }) })
});
export const legacyApplixGrammar: FormulaGrammar = Object.freeze({ ...gnumericGrammar, id: "legacy-applix",
  sheetSeparator: ":", rangeSeparator: "..", intersection: "", sheetSpans: false, qualifiedRangeEndpoints: true,
  absoluteSheetReferences: true, unquotedSheets: true, hashLogicals: true, wholeAxisReferences: false, qualifiedNames: false,
  functionAliases: Object.freeze({ IPAYMT: "IPMT", PAYMT: "PMT", PPAYMT: "PPMT" })
});
