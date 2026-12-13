import { excelMathImports } from "./function-export-names.js";
import { statisticsFunctionDescriptors } from "./statistics-function-descriptors.js";
import { dateFinanceFunctionDescriptors } from "./date-finance-function-descriptors.js";
import { numericFunctionDescriptors } from "./numeric-function-descriptors.js";
/** Released Gnumeric 1.12.61 descriptors; source binding in function-coverage.json. */
export const functionDescriptors: Readonly<Record<string, { readonly signature: string | null; readonly flags: string; readonly group: string }>> = {
  ...numericFunctionDescriptors,
  "EXCEL.BIN2OCT": numericFunctionDescriptors.BIN2OCT,
  ...Object.fromEntries(Object.entries(excelMathImports).map(([name, internal]) => [internal, {
    ...numericFunctionDescriptors[name as keyof typeof numericFunctionDescriptors], signature: "D"
  }])),
  ...statisticsFunctionDescriptors,
  ...dateFinanceFunctionDescriptors,
  "EXCEL.XIRR": dateFinanceFunctionDescriptors.XIRR,
  "EXCEL.AMORLINC": { ...dateFinanceFunctionDescriptors.AMORLINC, signature: "ffffff|f" },
  "EXCEL.DATEDIF": dateFinanceFunctionDescriptors.DATEDIF,
  "EXCEL.DATE": dateFinanceFunctionDescriptors.DATE,
  ...Object.fromEntries(["T.DIST.RT", "T.DIST.2T", "EXCEL.T.INV", "EXCEL.T.INV.2T"].map(name => [name, {
    signature: "ff", flags: "GNM_FUNC_SIMPLE", group: "fn-stat"
  }])),
  "PHI": {
    "signature": "f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "F.DIST": {
    "signature": "fffb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "GAUSS": statisticsFunctionDescriptors.NORMSDIST!,
  "T.DIST": {
    "signature": "ffb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "CHISQ.DIST": {
    "signature": "ffb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "NORM.S.DIST": {
    "signature": "fb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "LOGNORM.DIST": {
    "signature": "fffb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "BINOM.INV": statisticsFunctionDescriptors.CRITBINOM!,
  "F.INV": statisticsFunctionDescriptors.FINV!,
  "NEGBINOM.DIST": {
    "signature": "fffb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-stat"
  },
  "FLOOR.PRECISE": {
    "signature": "f|f",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_FIRST",
    "group": "fn-math"
  },
  ...Object.fromEntries(["CEILING.PRECISE", "ISO.CEILING"].map(name => [name, {
    signature: "f|f",
    flags: "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_FIRST",
    group: "fn-math"
  }])),
  "CEILING.MATH": {
    "signature": "f|ff",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_FIRST",
    "group": "fn-math"
  },
  "FLOOR.MATH": {
    "signature": "f|ff",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_FIRST",
    "group": "fn-math"
  },
  "ODF.PDURATION": dateFinanceFunctionDescriptors.G_DURATION,
  "EXCEL.PDURATION": dateFinanceFunctionDescriptors.G_DURATION,
  "EXCEL.ACCRINTM": dateFinanceFunctionDescriptors.ACCRINTM,
  "EXCEL.YEARFRAC": dateFinanceFunctionDescriptors.YEARFRAC,
  "EXCEL.EDATE": dateFinanceFunctionDescriptors.EDATE,
  "EXCEL.EOMONTH": { ...dateFinanceFunctionDescriptors.EOMONTH, signature: "ff" },
  "EXCEL.WORKDAY": dateFinanceFunctionDescriptors.WORKDAY,
  "EXCEL.DAYS360": dateFinanceFunctionDescriptors.DAYS360,
  "EXCEL.NETWORKDAYS": { ...dateFinanceFunctionDescriptors.NETWORKDAYS, signature: "ff|A" },
  "ODF.QUOTIENT": numericFunctionDescriptors.QUOTIENT,
  ...Object.fromEntries(["BITAND", "BITOR", "BITXOR", "BITLSHIFT", "BITRSHIFT"].map(name => [
    "EXCEL." + name, { signature: "ff", flags: "GNM_FUNC_SIMPLE", group: "fn-numtheory" }
  ])),
  "EXCEL.GAMMA": numericFunctionDescriptors.GAMMA,
  "EXCEL.GAMMALN": numericFunctionDescriptors.GAMMALN,
  "EXCEL.GAMMALN.PRECISE": numericFunctionDescriptors.GAMMALN,
  "EXCEL.POWER": { signature: "ff", flags: "GNM_FUNC_SIMPLE", group: "fn-math" },
  "EXCEL.GCD": numericFunctionDescriptors.GCD,
  "EXCEL.LCM": numericFunctionDescriptors.LCM,
  "EXCEL.MMULT": numericFunctionDescriptors.MMULT,
  "EXCEL.AVERAGE": statisticsFunctionDescriptors.AVERAGE!,
  "EXCEL.COUNT": statisticsFunctionDescriptors.COUNT!,
  "EXCEL.STEYX": statisticsFunctionDescriptors.STEYX!,
  "EXCEL.LINEST": statisticsFunctionDescriptors.LINEST!,
  "EXCEL.TREND": statisticsFunctionDescriptors.TREND!,
  "EXCEL.GROWTH": statisticsFunctionDescriptors.GROWTH!,
  "EXCEL.CONVERT": numericFunctionDescriptors.CONVERT,
  "EXCEL.SMALL": statisticsFunctionDescriptors.SMALL!,
  "EXCEL.LARGE": statisticsFunctionDescriptors.LARGE!,
  "EXCEL.BESSELI": numericFunctionDescriptors.BESSELI,
  "EXCEL.BESSELJ": numericFunctionDescriptors.BESSELJ,
  "EXCEL.BESSELK": numericFunctionDescriptors.BESSELK,
  "EXCEL.BESSELY": numericFunctionDescriptors.BESSELY,
  ...Object.fromEntries(["EXCEL.DMIN", "EXCEL.DMAX", "EXCEL.DAVERAGE"].map(name => [name, {
    signature: "rSr", flags: "GNM_FUNC_SIMPLE", group: "fn-database"
  }])),
  "DAVERAGE": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DCOUNT": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DCOUNTA": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DGET": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DMAX": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DMIN": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DPRODUCT": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DSTDEV": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DSTDEVP": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DSUM": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DVAR": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "DVARP": {
    "signature": "rSr",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  "GETPIVOTDATA": {
    "signature": "rs",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-database"
  },
  ...Object.fromEntries(["CELL", "EXCEL.CELL"].map(name => [name, {
    signature: "s|r", flags: "GNM_FUNC_SIMPLE", group: "fn-info"
  }])),
  "ERROR.TYPE": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "INFO": {
    "signature": "s",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISOMITTED": {
    "signature": "?",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISBLANK": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISERR": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISERROR": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISEVEN": {
    "signature": "f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISLOGICAL": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISNA": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISNONTEXT": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISNUMBER": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISODD": {
    // Match Excel numeric validation, including text and error propagation.
    "signature": "f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISREF": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ISTEXT": {
    "signature": "E",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "N": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "NA": {
    "signature": "",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "TYPE": {
    "signature": "?",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "COUNTBLANK": {
    "signature": "r",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "ERROR": {
    "signature": "s",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "EXPRESSION": {
    "signature": "r",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "GET.FORMULA": {
    "signature": "r",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "FORMULATEXT": {
    "signature": "r",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "GET.LINK": {
    "signature": "r",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  ...Object.fromEntries(["ISFORMULA", "EXCEL.ISFORMULA"].map(name => [name, {
    signature: "r", flags: "GNM_FUNC_SIMPLE", group: "fn-info"
  }])),
  "GETENV": {
    "signature": "s",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-info"
  },
  "AND": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_UNITLESS",
    "group": "fn-logical"
  },
  "OR": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_UNITLESS",
    "group": "fn-logical"
  },
  "NOT": {
    "signature": "b",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_UNITLESS",
    "group": "fn-logical"
  },
  ...Object.fromEntries(["IFERROR", "EXCEL.IFERROR"].map(name => [name, {
    "signature": "EE",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_SECOND",
    "group": "fn-logical"
  }])),
  "IFNA": {
    "signature": "EE",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_SECOND",
    "group": "fn-logical"
  },
  "IFS": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-logical"
  },
  "SWITCH": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-logical"
  },
  "TRUE": {
    "signature": "",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_UNITLESS",
    "group": "fn-logical"
  },
  "FALSE": {
    "signature": "",
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_UNITLESS",
    "group": "fn-logical"
  },
  "XOR": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE + GNM_FUNC_AUTO_UNITLESS",
    "group": "fn-logical"
  },
  ...Object.fromEntries(["ADDRESS", "EXCEL.ADDRESS"].map(name => [name, {
    signature: "ff|fbs",
    flags: "GNM_FUNC_SIMPLE",
    group: "fn-lookup"
  }])),
  "AREAS": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "CHOOSE": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "COLUMN": {
    "signature": "|A",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "COLUMNNUMBER": {
    "signature": "s",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "COLUMNS": {
    "signature": "A",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "HLOOKUP": {
    "signature": "EAf|bb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "HYPERLINK": {
    "signature": "S|S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  ...Object.fromEntries(["INDIRECT", "EXCEL.INDIRECT"].map(name => [name, {
    signature: "s|b",
    flags: "GNM_FUNC_SIMPLE",
    group: "fn-lookup"
  }])),
  ...Object.fromEntries(["INDEX", "EXCEL.INDEX"].map(name => [name, {
    signature: "A|fff",
    flags: "GNM_FUNC_SIMPLE",
    group: "fn-lookup"
  }])),
  "LOOKUP": {
    "signature": "EA|r",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "MATCH": {
    "signature": "EA|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  ...Object.fromEntries(["OFFSET", "EXCEL.OFFSET"].map(name => [name, {
    signature: "rff|ff",
    flags: "GNM_FUNC_SIMPLE",
    group: "fn-lookup"
  }])),
  "ROW": {
    "signature": "|A",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "ROWS": {
    "signature": "A",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "SHEETS": {
    "signature": "|A",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "SHEET": {
    "signature": "|A",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "DROP": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "TRIMRANGE": {
    "signature": "A|ff",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "TAKE": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "EXCEL.FILTER": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "EXCEL.SORT": {
    "signature": "A|ffb",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "SORT": {
    "signature": "r|f",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "TRANSPOSE": {
    "signature": "A",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  ...Object.fromEntries(["WRAPCOLS", "WRAPROWS"].map(name => [name, {
    signature: "Af|?", flags: "GNM_FUNC_RETURNS_NON_SCALAR", group: "fn-lookup"
  }])),
  ...Object.fromEntries(["CHOOSECOLS", "CHOOSEROWS"].map(name => [name, {
    signature: null, flags: "GNM_FUNC_RETURNS_NON_SCALAR", group: "fn-lookup"
  }])),
  "MAP": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "SEQUENCE": {
    "signature": "|FFFF",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "HSTACK": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "VSTACK": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "TOCOL": {
    "signature": "A|fb",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "EXPAND": {
    "signature": "A|FF?",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "UNIQUE": {
    "signature": "A|bb",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "VLOOKUP": {
    "signature": "EAf|bb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "XLOOKUP": {
    "signature": "EAA|?ff",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "XMATCH": {
    "signature": "EA|ff",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-lookup"
  },
  "ARRAY": {
    "signature": null,
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "FLIP": {
    "signature": "A|b",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-lookup"
  },
  "ASC": {
    "signature": "s",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["CHAR", "EXCEL.CHAR"].map(name => [name, {
    "signature": "f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  }])),
  "UNICHAR": {
    "signature": "f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "CLEAN": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "CODE": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "UNICODE": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "CONCAT": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "ARRAYTOTEXT": {
    "signature": "A|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "CONCATENATE": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "DOLLAR": {
    "signature": "f|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "ENCODEURL": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["EXACT", "EXCEL.EXACT"].map(name => [name, {
    signature: "SS", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  ...Object.fromEntries(["FIND", "EXCEL.FIND"].map(name => [name, {
    signature: "SS|f", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "FINDB": {
    "signature": "SS|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "FIXED": {
    "signature": "f|fb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "JIS": {
    "signature": "s",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["LEFT", "EXCEL.LEFT"].map(name => [name, {
    signature: "S|f", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "LEFTB": {
    "signature": "S|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "LEN": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "LENB": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["LOWER", "EXCEL.LOWER"].map(name => [name, {
    signature: "S", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  ...Object.fromEntries(["MID", "EXCEL.MID"].map(name => [name, {
    signature: "Sff", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "MIDB": {
    "signature": "Sff",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "NUMBERVALUE": {
    "signature": "S|SS",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "PROPER": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["REPLACE", "EXCEL.REPLACE"].map(name => [name, {
    signature: "SffS", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "REPLACEB": {
    "signature": "SffS",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "REPT": {
    "signature": "Sf",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["RIGHT", "EXCEL.RIGHT"].map(name => [name, {
    signature: "S|f", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "RIGHTB": {
    "signature": "S|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["SEARCH", "EXCEL.SEARCH"].map(name => [name, {
    signature: "SS|f", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "SEARCHB": {
    "signature": "SS|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "REGEXTEST": {
    "signature": "SS|F",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "REGEXEXTRACT": {
    signature: "SS|NN", flags: "GNM_FUNC_RETURNS_NON_SCALAR", group: "fn-string"
  },
  "REGEXREPLACE": {
    "signature": "SSS|fb",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["SUBSTITUTE", "EXCEL.SUBSTITUTE"].map(name => [name, {
    "signature": name === "EXCEL.SUBSTITUTE" ? "SSS|F" : "SSS|f",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  }])),
  "T": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["TEXT", "EXCEL.TEXT"].map(name => [name, {
    signature: "Ss", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  ...Object.fromEntries(["TEXTAFTER", "TEXTBEFORE", "EXCEL.TEXTAFTER", "EXCEL.TEXTBEFORE"].map(name => [name, {
    "signature": "SA|fff?",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  }])),
  "TEXTJOIN": {
    "signature": null,
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "TEXTSPLIT": {
    "signature": "SA|A?f?",
    "flags": "GNM_FUNC_RETURNS_NON_SCALAR",
    "group": "fn-string"
  },
  "TRIM": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  ...Object.fromEntries(["UPPER", "EXCEL.UPPER"].map(name => [name, {
    signature: "S", flags: "GNM_FUNC_SIMPLE", group: "fn-string"
  }])),
  "VALUE": {
    "signature": "S",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  },
  "VALUETOTEXT": {
    "signature": "E|N",
    "flags": "GNM_FUNC_SIMPLE",
    "group": "fn-string"
  }
};
