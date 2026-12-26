import type { CellValue, FormulaSemantics, SheetSize, Workbook } from "@poe-code/spreadsheet-ast";

export interface Span { readonly start: number; readonly end: number }
export interface ParsePosition {
  /** Workbook sheet ID; parsing and rewriting also accept display names, with IDs taking precedence. */
  readonly sheet: string;
  readonly row: number;
  readonly column: number;
}
export interface Axis { readonly value: number; readonly relative: boolean }
/** A binary-format name use retains identity while copies displace its definition.
 * Offsets apply to references resolved at the current definition's declaration
 * anchor. Copy adds row/column deltas only in relative mode and always adds tab
 * displacement unless sheetRelative is false; moving leaves offsets intact. */
export interface NameRelocation {
  readonly relative: boolean;
  readonly row: number;
  readonly column: number;
  readonly sheet: number;
  readonly sheetRelative?: boolean;
  /** Stable source-to-target sheet names retained across tab reordering.
   * The numeric sheet displacement is applied after this mapping. */
  readonly sheetMapping?: Readonly<Record<string, string | null>>;
}
export interface ReferenceEndpoint {
  readonly row?: Axis;
  readonly column?: Axis;
  readonly sheet?: string;
  /** OpenFormula sheet relativity; a missing flag retains fixed named-sheet semantics. */
  readonly sheetRelative?: boolean;
  /** Resolved at the parse anchor when workbook tab order is available. */
  readonly sheetOffset?: number;
  readonly workbook?: string;
}
export type LabelReference = { readonly quoted?: boolean; readonly scalar: boolean } & (
  | { readonly kind?: "implicit"; readonly axis: "row" | "column"; readonly referenceClass: "reference" | "value";
      /** OpenFormula's contiguous automatic range differs from Calc/BIFF data-area expansion. */
      readonly semantics?: "openformula" }
  | { readonly kind: "radical"; readonly dataClass: "reference" | "value" | "array";
      /** Present for a multiple-cell label; the parent anchor is the final member. */
      readonly preceding?: readonly (Span & { readonly kind: "reference"; readonly first: ReferenceEndpoint })[];
      /** The following BIFF Area, or null for AreaErr; independent of the label anchor. */
      readonly data: (Span & { readonly kind: "reference"; readonly first: ReferenceEndpoint; readonly last: ReferenceEndpoint }) | null }
);
export type FormulaNode = Span & (
  | { readonly kind: "literal"; readonly value: CellValue }
  | { readonly kind: "omitted" }
  | { readonly kind: "reference"; readonly first: ReferenceEndpoint; readonly last?: ReferenceEndpoint;
      /** A live label anchor, not the data range it currently selects. */
      readonly label?: LabelReference }
  | { readonly kind: "table-column"; readonly table: string; readonly column?: string; readonly lastColumn?: string; readonly currentRow?: boolean; readonly sections?: readonly string[] }
  | { readonly kind: "name"; readonly name: string; readonly sheet?: string;
      readonly relocation?: NameRelocation;
      /** Empty means the current workbook; without a sheet it selects only global names. */
      readonly workbook?: string }
  | { readonly kind: "unary"; readonly op: "+" | "-" | "%"; readonly child: FormulaNode }
  | { readonly kind: "binary"; readonly op: string; readonly left: FormulaNode; readonly right: FormulaNode }
  | { readonly kind: "parentheses"; readonly child: FormulaNode }
  | { readonly kind: "call"; readonly name: string; readonly spelling: string; readonly args: readonly FormulaNode[] }
  | { readonly kind: "invoke"; readonly callee: FormulaNode; readonly args: readonly FormulaNode[] }
  | { readonly kind: "array"; readonly rows: readonly (readonly FormulaNode[])[] }
);
export interface FormulaGrammar {
  readonly id: string;
  readonly address: "a1" | "r1c1";
  /** SC uses zero-based row numbers in otherwise A1 references. */
  readonly rowBase?: 0 | 1;
  readonly arguments: string;
  readonly arrayColumn: string;
  readonly arrayRow: string;
  readonly intersection: string;
  readonly union: string;
  readonly sheetSeparator: string;
  readonly bracketReferences: boolean;
  readonly stringEscape: "backslash" | "double" | "raw";
  readonly leftAssociativePower: boolean;
  readonly prefixes: readonly string[];
  readonly functionPrefixes: readonly string[];
  readonly functionAliases?: Readonly<Record<string, string>>;
  readonly functionExportAliases?: Readonly<Record<string, string>>;
  readonly odfRoundingArguments?: boolean;
  readonly excelNumericHandlers?: boolean;
  readonly functionPrefixAliases?: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly booleanFunctions?: boolean;
  readonly functionArgumentInsertions?: Readonly<Record<string, { readonly arity: number; readonly index: number; readonly value: CellValue }>>;
  readonly nativeNames?: boolean;
  readonly singleQuotedStrings?: boolean;
  readonly quotedLabels?: "openformula" | "calc";
  /** Permit ssconvert's live label anchors in internal workbook expressions. */
  readonly internalLabels?: boolean;
  readonly internalNames?: boolean;
  readonly quotedErrors?: boolean;
  readonly rangeSeparator?: string;
  readonly sheetSpans?: boolean;
  readonly qualifiedRangeEndpoints?: boolean;
  readonly absoluteSheetReferences?: boolean;
  readonly unquotedSheets?: boolean;
  readonly quoteSheetName?: (name: string) => string;
  readonly hashLogicals?: boolean;
  readonly wholeAxisReferences?: boolean;
  readonly qualifiedNames?: boolean;
}
export interface FormulaDocument extends FormulaSemantics {
  readonly source: string;
  readonly grammar: FormulaGrammar;
  readonly position: ParsePosition;
  readonly root: FormulaNode;
  readonly sheetNames?: Readonly<Record<string, string>>;
  readonly sheetOrder?: readonly string[];
  readonly sheetSizes?: Readonly<Record<string, SheetSize>>;
}
export interface FormulaParseOptions extends FormulaSemantics {
  readonly grammar?: FormulaGrammar;
  readonly position: ParsePosition;
  readonly workbook?: Workbook;
  readonly signal?: AbortSignal;
  readonly maximumDepth?: number | undefined;
  /** Optional node and label lookup quota; defaults to Infinity. */
  readonly maximumNodes?: number;
  /** Optional formula source length quota; defaults to Infinity. */
  readonly maximumLength?: number;
  /** Charge parser nodes and label lookup work to an enclosing operation. */
  readonly onWork?: () => void;
  readonly onName?: (name: string, sheet?: string) => void;
}
export type FormulaParseResult =
  | { readonly ok: true; readonly document: FormulaDocument }
  | { readonly ok: false; readonly source: string; readonly diagnostic: Span & { readonly code: "syntax"; readonly message: string } };
