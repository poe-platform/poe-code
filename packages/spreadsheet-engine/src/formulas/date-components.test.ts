import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";
import { defaultSsconvertLimits } from "../engine.js";

describe("date-components", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  // Excel's DATE_around_1900.xlsx caches DAY(0)=0 and MONTH(0)=1;
  // TEXT(0) and TEXT(60) establish January 0 and February 29, 1900.
  it.each([
    [0, 0, 1, 1900], [0.5, 0, 1, 1900], [0.999999, 0, 1, 1900],
    [1, 1, 1, 1900], [59, 28, 2, 1900], [59.999999, 28, 2, 1900],
    [60, 29, 2, 1900], [60.5, 29, 2, 1900], [60.999999, 29, 2, 1900],
    [61, 1, 3, 1900], [45351, 29, 2, 2024]
  ])("extracts Excel calendar components from serial %s", (serial, day, month, year) => {
    const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells:
      ["DAY", "MONTH", "YEAR"].map((name, row) => ({
        row, column: 0, formula: `=${name}(${serial})`, value: { kind: "blank" as const }
      }))
    }] }, context, true);
    expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
      [day, month, year].map(value => ({ kind: "number", value }))
    );
  });

  it.each([
    [0, 1, 1, 1904], [0.999999, 1, 1, 1904], [1, 2, 1, 1904], [59, 29, 2, 1904],
    [60, 1, 3, 1904], [60.999999, 1, 3, 1904], [61, 2, 3, 1904]
  ])("preserves the 1904 calendar for serial %s", (serial, day, month, year) => {
    const output = recalculateWorkbook({ dateSystem: "1904", sheets: [{ id: "s", name: "Dates", cells:
      ["DAY", "MONTH", "YEAR"].map((name, row) => ({
        row, column: 0, formula: `=${name}(${serial})`, value: { kind: "blank" as const }
      }))
    }] }, context, true);
    expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
      [day, month, year].map(value => ({ kind: "number", value }))
    );
  });

  it.each(["DAY", "MONTH", "YEAR"])("preserves %s argument errors", name => {
    const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells:
      ["1/0", '"not a date"', "2147483647"].map((argument, row) => ({
        row, column: 0, formula: `=${name}(${argument})`, value: { kind: "blank" as const }
      }))
    }] }, context, true);
    expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
      ["#DIV/0!", "#VALUE!", "#NUM!"].map(value => ({ kind: "error", value }))
    );
  });

  // IronCalc cbb40012a4e3a69a989058ce0e24e17438668522 Excel caches:
  // DATE_DAY_MONTH_YEAR.xlsx row 6 and DATE_excel_1904.xlsx rows 6/9.
  describe.each(["1900", "1904"] as const)("negative date components in %s", dateSystem => {
    it.each([-1, -0.1, -0.000001, -1462])("rejects serial %s", serial => {
      const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Dates", cells:
        ["DAY", "MONTH", "YEAR"].map((name, row) => ({
          row, column: 0, formula: `=${name}(${serial})`, value: { kind: "blank" as const }
        }))
      }] }, context, true);
      expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
        Array.from({ length: 3 }, () => ({ kind: "error", value: "#NUM!" }))
      );
    });
  });
});

describe("date-text-source-regression", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 100, workbookWork: 10000 },
    own() {}
  };
  // Released src/number-match.c: re_yyyymmdd3, re_mmddyyyy, handle_year and got_date.
  // Calendar facts and cutoff controls are independent of the product date helpers.
  it.each(["1900", "1904"] as const)("coerces released numeric date spellings under %s", dateSystem => {
    const formulas = [
      '=DATEVALUE("2024/2-29")', '=DATEVALUE("2/29/2024")',
      '=YEAR("1/2/29")', '=YEAR("1/2/30")',
      '=DAY("2024-02-29 25:00:00")', '=DAY("2024-03-01 -1:00:00")',
      '=YEAR("2024/2/30")', '=YEAR("13/1/2024")', '=YEAR("2024-02-29 garbage")',
      '=YEAR("2024-02-29 2024-03-01 12:00:00")', '=YEAR("0001-01-01")',
      '=HOUR("2024-02-29 1230")', '=SECOND("2024-02-29 123045")',
      '=HOUR("2024-02-29 12:00:00.")', '=SECOND("2024-02-29 30.0")',
      '=MINUTE("2024-02-29 1230.5")', '=HOUR("2024-02-29 123045.5")',
      '=HOUR("2024-02-29 1pm")', '=HOUR("2024-02-29 1.5pm")',
      '=HOUR("2024-02-29 1:30.5pm")'
    ];
    const result = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: formulas.map((formula, row) => ({
      row, column: 0, formula, formulaDirty: true, value: { kind: "number" as const, value: 0 }
    })) }] }, context);
    expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "number", value: dateSystem === "1900" ? 45351 : 43889 },
      { kind: "number", value: dateSystem === "1900" ? 45351 : 43889 },
      { kind: "number", value: 2029 }, { kind: "number", value: 1930 },
      { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#VALUE!" },
      { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#VALUE!" },
      { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#VALUE!" },
      { kind: "error", value: "#VALUE!" }, { kind: "number", value: 12 },
      { kind: "number", value: 45 }, { kind: "number", value: 12 },
      { kind: "number", value: 30 }, { kind: "number", value: 12 },
      { kind: "number", value: 12 }, { kind: "number", value: 13 },
      { kind: "error", value: "#VALUE!" }, { kind: "error", value: "#VALUE!" }
    ]);
  });
});

describe("datedif", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ["d", 397], ["m", 13], ["y", 1], ["md", 1], ["ym", 1], ["yd", 32]
  ] as const)("accepts every casing of DATEDIF unit %s in literals and references", (unit, expected) => {
    const variants = [...new Set([unit, unit.toUpperCase(), unit[0]!.toUpperCase() + unit.slice(1), unit[0] + unit.slice(1).toUpperCase()])];
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells:
      variants.flatMap((value, row) => [
        { row, column: 0, value: { kind: "string" as const, value } },
        { row, column: 1, formula: `=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),"${value}")`, value: { kind: "blank" as const } },
        { row, column: 2, formula: `=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),A${row + 1})`, value: { kind: "blank" as const } }
      ])
    }] }, context, true);
    expect(result.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual(variants.flatMap(() => [{ kind: "number", value: expected }, { kind: "number", value: expected }]));
  });

  it.each([
    ['""', "#VALUE!"], ['"days"', "#VALUE!"], ['"DM"', "#VALUE!"], ['" D"', "#VALUE!"], ['"D "', "#VALUE!"],
    ["1", "#VALUE!"], ["TRUE", "#VALUE!"], ["1/0", "#DIV/0!"], ["NA()", "#N/A"]
  ])("preserves invalid-unit and error handling for DATEDIF unit %s", (unit, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${unit}`, value: { kind: "blank" } },
      { row: 0, column: 1, formula: `=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),${unit})`, value: { kind: "blank" } },
      { row: 0, column: 2, formula: "=DATEDIF(DATE(2025,1,1),DATE(2026,2,2),A1)", value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells.slice(1).map(cell => cell.value))
      .toEqual([{ kind: "error", value: expected }, { kind: "error", value: expected }]);
  });

  it.each([
    ['DATEDIF(DATE(2026,2,2),DATE(2025,1,1),"D")', "#NUM!"],
    ['DATEDIF("invalid",DATE(2026,2,2),"D")', "#VALUE!"],
    ['DATEDIF(NA(),DATE(2026,2,2),"D")', "#N/A"],
    ['DATEDIF(DATE(2025,1,1),1/0,"D")', "#DIV/0!"]
  ])("preserves date validation for %s", (formula, expected) => {
    const result = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(result.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: expected });
  });
});

describe("datevalue-leap-day", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
  };

  it.each([
    ['DATEVALUE("29-Feb-1900")', 60],
    ['DATEVALUE("2/29/1900")', 60],
    ['DATEVALUE("1900-02-29")', 60],
    ['DATEVALUE("February 29, 1900")', 60],
    ['DATEVALUE("29-Feb-1900 12:30:00")', 60],
    ['DATEVALUE("2/28/1900")', 59],
    ['DATEVALUE("3/1/1900")', 61],
    ['DATEVALUE("2/29/2000")', 36585],
    ['VALUE("2/29/1900 12:00:00")', 60.5],
    ['TIMEVALUE("29-Feb-1900 12:00:00")', 0.5],
    ...["30-Feb-1900", "2/30/1900", "29-Feb-1901", "2/29/2100", "31-Apr-1900",
      "2/29/1900 garbage", "29-Feb-1900 25:00:00", "2/29/1900 -1:00:00"
    ].map(text => [`DATEVALUE("${text}")`, "#VALUE!"] as const),
    ["DATEVALUE(60)", "#VALUE!"],
    ["DATEVALUE(TRUE)", "#VALUE!"],
    ["DATEVALUE(FALSE)", "#VALUE!"]
  ] as const)("evaluates %s in Excel's 1900 calendar", (formula, value) => {
    const output = recalculateWorkbook({ dateSystem: "1900", sheets: [{ id: "s", name: "Dates", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  });

  it.each(["29-Feb-1900", "2/29/1900"])("rejects the fictitious %s in the 1904 calendar", text => {
    const output = recalculateWorkbook({ dateSystem: "1904", sheets: [{ id: "s", name: "Dates", cells: [
      { row: 0, column: 0, formula: `=DATEVALUE("${text}")`, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(output.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
  });
});

describe("days360-zero", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };

  // Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // DATE_AND_TIME/DAYS_DAYS360.xlsx, Sheet1!D64:D69.
  it.each([
    ["=DAYS360(45658,B1)", -45001], ["=DAYS360(B1,45667)", 45010],
    ["=DAYS360(,45658)", 45001], ["=DAYS360(45667,)", -45010],
    ["=DAYS360(B1,C1)", 0], ["=DAYS360(,)", 0],
    ["=DAYS360(45667,0)", -45010], ["=DAYS360(45667,0.5)", -45010]
  ] as const)("retains the Excel zero-date boundary in %s", (formula, value) => {
    const book = { sheets: [{ id: "s", name: "Days", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" as const } }
    ] }] };
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value });
  });
});

describe("international-workdays", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal,
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
    own() {}
  };
  function calculate(formula: string, dateSystem: "1900" | "1904" = "1900") {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [{
      row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" }
    }] }] }, context).sheets[0]!.cells[0]!.value;
  }

  it.each([
    ["=WORKDAY.INTL(DATE(2025,1,9),1,7)", 45669],
    ["=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),7)", 2],
    ["=WORKDAY.INTL(DATE(2025,1,12),-1,7)", 45666],
    ["=WORKDAY.INTL(DATE(2025,1,11),-1,7)", 45666],
    ["=WORKDAY.INTL(DATE(2025,1,11),0,7)", 45668],
    ["=NETWORKDAYS.INTL(DATE(2025,1,12),DATE(2025,1,9),7)", -2],
    ["=WORKDAY.INTL(DATE(2025,1,10),1)", 45670],
    ["=WORKDAY.INTL(DATE(2025,1,10),1,,{45670})", 45671],
    ["=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12))", 2],
    ['=WORKDAY.INTL(DATE(2025,1,9),1,"0000110")', 45669],
    ['=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),"0000110")', 2],
    ['=WORKDAY.INTL(DATE(2025,1,9),1,"0000000")', 45667],
    ['=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),"1111111")', 0],
    ["=WORKDAY.INTL(DATE(2025,1,9),1,7,{45669;45669})", 45670],
    ["=NETWORKDAYS.INTL(DATE(2025,1,9),DATE(2025,1,12),7,{45667;45669;45669})", 1],
    ["=WORKDAY.INTL(45666.9,1.9,7)", 45669]
  ])("calculates %s", (formula, value) => {
    expect(calculate(formula as string)).toEqual({ kind: "number", value });
  });

  it.each([
    [1, 45670], [2, 45671], [3, 45669], [4, 45669], [5, 45669], [6, 45669], [7, 45669],
    [11, 45670], [12, 45669], [13, 45669], [14, 45669], [15, 45669], [16, 45669], [17, 45669]
  ])("supports weekend code %s", (weekend, value) => {
    expect(calculate(`=WORKDAY.INTL(DATE(2025,1,11),1,${weekend})`)).toEqual({ kind: "number", value });
    expect(calculate(`=NETWORKDAYS.INTL(DATE(2025,1,6),DATE(2025,1,19),${weekend})`))
      .toEqual({ kind: "number", value: weekend < 10 ? 10 : 12 });
  });

  it.each([
    ["=WORKDAY.INTL(45666,1,0)", "#NUM!"],
    ["=NETWORKDAYS.INTL(45666,45669,8)", "#NUM!"],
    ['=WORKDAY.INTL(45666,1,"000011")', "#VALUE!"],
    ['=NETWORKDAYS.INTL(45666,45669,"00001x0")', "#VALUE!"],
    ['=WORKDAY.INTL(45666,1,"1111111")', "#VALUE!"],
    ["=WORKDAY.INTL(45666,1,1/0)", "#DIV/0!"],
    ["=NETWORKDAYS.INTL(45666,45669,7,{#DIV/0!})", "#DIV/0!"],
    ["=WORKDAY.INTL(45666)", "#N/A"],
    ["=NETWORKDAYS.INTL(45666,45669,7,,1)", "#N/A"]
  ])("validates %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "error", value });
  });

  it("uses the workbook date system", () => {
    expect(calculate("=WORKDAY.INTL(DATE(2025,1,9),1,7)", "1904"))
      .toEqual({ kind: "number", value: 44207 });
  });
});

describe("named-month-dates", () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000, workbookWork: 100000 }
  };

  it.each(["1900", "1904"] as const)("calculates English month-name dates in the %s calendar", dateSystem => {
    const offset = dateSystem === "1904" ? 1462 : 0;
    const cases = [
      ['DATEVALUE("28-Nov-2026")', 46354 - offset],
      ['DATEVALUE("Nov 28, 2026")', 46354 - offset],
      ['DATEVALUE("28 November 2026")', 46354 - offset],
      ['DATEVALUE("2026/nOv/28")', 46354 - offset],
      ['DATEVALUE("1-Mar-1900")', 61 - offset],
      ['DATEVALUE("29-Feb-2024")', 45351 - offset],
      ['DATEVALUE("28-Nov-2026 12:30:00")', 46354 - offset],
      ['TIMEVALUE("November 28, 2026 12:00:00")', 0.5],
      ['YEAR("1-Jan-29")', 2029], ['YEAR("1-Jan-30")', 1930],
      ['MONTH("28-Nov-2026")', 11], ['DAY("Nov 28, 2026")', 28],
      ['VALUE("Nov 28, 2026")', 46354 - offset],
      ['VALUE("1,234")', 1234], ['VALUE("12,34")', "#VALUE!"],
      ['NUMBERVALUE("28-Nov-2026")', "#VALUE!"],
      ...["31-Nov-2026", "29-Feb-2023", "28-Novemberx-2026", "28-Nove-2026",
        "0-Nov-2026", "28-Nov-2026 garbage", "Nov 28, 2026 25:00:00", "Nov 28, 2026 -1:00:00",
        "28--Nov-2026", "28-Nov-2026 2026-11-28 12:00:00"
      ].map(text => [`DATEVALUE("${text}")`, "#VALUE!"] as const)
    ] as const;
    const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Sheet1", cells:
      cases.map(([formula], row) => ({ row, column: 0, formula: `=${formula}`, value: { kind: "blank" as const } }))
    }] }, context, true);
    expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(cases.map(([, value]) => ({
      kind: typeof value === "number" ? "number" : "error", value
    })));
  });

  it.each([
    ["January", 1], ["February", 2], ["March", 3], ["April", 4], ["May", 5], ["June", 6],
    ["July", 7], ["August", 8], ["September", 9], ["October", 10], ["November", 11], ["December", 12]
  ] as const)("recognizes full and abbreviated %s", (month, value) => {
    const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells:
      [month, month.slice(0, 3)].map((name, row) => ({
        row, column: 0, formula: `=MONTH("1-${name}-2026")`, value: { kind: "blank" as const }
      }))
    }] }, context, true);
    expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual([
      { kind: "number", value }, { kind: "number", value }
    ]);
  });

  it.each(["1900", "1904"] as const)("parses English month names in the %s calendar", dateSystem => {
    const cases: [string, number | string][] = [
      ...["28-Nov-2026", "Nov 28, 2026", "28 November 2026", "NOVEMBER/28/2026", "2026-Nov-28"].map(
        text => [`DATEVALUE("${text}")`, dateSystem === "1900" ? 46354 : 44892] as [string, number]),
      ['DATEVALUE("1-Mar-1900")', dateSystem === "1900" ? 61 : -1401],
      ['DATEVALUE("29-Feb-2024")', dateSystem === "1900" ? 45351 : 43889],
      ['MONTH("28-Nov-2026")', 11], ['YEAR("Nov 28, 29")', 2029],
      ['YEAR("Nov 28, 30")', 1930], ['HOUR("28-Nov-2026 13:30:00")', 13],
      ...["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"].map(
        (month, index) => [`MONTH("1-${month}-2026")`, index + 1] as [string, number]),
      ['VALUE("1,25")', "#VALUE!"], ['VALUE("1,25,2026")', "#VALUE!"],
      ['NUMBERVALUE("Nov 28, 2026")', "#VALUE!"], ['VALUE("1,250")', 1250],
      ...["29-Feb-2026", "31-Apr-2026", "28-Nove-2026", "28-Nov-2026 garbage", "Nov 28", "28-Nov-2026 25:00:00"].map(
        text => [`DATEVALUE("${text}")`, "#VALUE!"] as [string, string]),
    ];
    const result = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: cases.map(([formula], row) => ({
      row, column: 0, formula: `=${formula}`, value: { kind: "blank" as const }
    })) }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(result.sheets[0]!.cells.map(cell => cell.value)).toEqual(cases.map(([, value]) => ({
      kind: typeof value === "number" ? "number" : "error", value
    })));
  });
});

describe("time", () => {
  it.each([
    ["TIME(3.1,20.7,0.9)", 12000 / 86400],
    ["TIME(3.9,0,0)", 3 / 24],
    ["TIME(0,20.9,0)", 20 / 1440],
    ["TIME(0,0,0.9)", 0],
    ["TIME(0,0,59.9)", 59 / 86400],
    ["TIME(25.9,61.9,61.9)", 7321 / 86400],
    ["TIME(12.9,-2.9,10.9)", 43090 / 86400],
    ["TIME(12.9,0,-110.9)", 43090 / 86400],
    ["TIME(-1.9,120.9,10.9)", 3610 / 86400],
    ["TIME(-0.9,-0.9,-0.9)", 0],
    ["TIME(1.9,-60.9,0)", 0],
    ['TIME("3.1","20.7","0.9")', 12000 / 86400],
    ["ODF.TIME(3.1,20.7,0.9)", 12402.9 / 86400]
  ] as const)("calculates %s as %s", (formula, expected) => {
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
      { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
    ] }] }, {
      own() {}, signal: new AbortController().signal,
      environment: { env: {}, locale: "C", timezone: "UTC" },
      limits: { inputBytes: 10000, outputBytes: 10000, cells: 100, sheets: 1, operations: 10000 }
    }, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 14) });
  });
});
