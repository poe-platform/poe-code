import type {docxBidiParagraph, DocxShapedGlyph} from "./docx-bidi.js";
import type {SofficeSnapshot} from "./retained-input.js";
import type { DocxRunBorder } from "./docx-run-border.js";
import type { FootnoteLine } from "./docx-footnotes.js";
import type { DocxPageSize } from "./docx-page-size.js";
import type {DocxCellVertical} from "./docx-cell-vertical.js";
import type { DocxLineSpacing } from "./docx-line-spacing.js";
import type { DocxParagraphBorder } from "./docx-paragraph-borders.js";
import type { DocxTabStop } from "./docx-tab-stops.js";
import type { DocxPageBorders } from "./docx-page-borders.js";
import type { DocxTableBorders } from "./docx-table-borders.js";
import type { DocxFontFamily } from "./docx-run-font.js";
import type { DocxIndent } from "./docx-indent.js";
import type { DocxStories, DocxStoryStyle } from "./docx-stories.js";
import type { DocxMathBox } from "./docx-math.js";
export type RetainedDocxList = Pick<NonNullable<Awaited<ReturnType<import("./retained-docx-numbering.js").DocxNumbering["next"]>>>, "id" | "level" | "number" | "initialStarts" | "levelFormats" | "isLegal" | "format" | "template" | "suffix" | "alignment" | "bold" | "italic" | "size"> & {fontFamily?: string | undefined; prefixBytes: number; indent: DocxIndent | undefined};

type CellShapedLine = ReturnType<NonNullable<Awaited<ReturnType<typeof docxBidiParagraph>>>["line"]>;

/** Scalar handles into a shared bounded collection of retained text blocks. */
export interface RetainedTextSnapshot { readonly firstPage: number; readonly firstBlock: number; readonly count: number; readonly trackRevisions?: boolean; readonly namedStyles?: SofficeSnapshot }

export interface RetainedTextFrame {
  writer?: boolean | undefined;
  anchor?: number | undefined;
  x: number; y: number; width: number; height: number; first: boolean; rotation: number; verticalAlign?: string | undefined;
  word?: {
    id: number;
    anchor: "inline" | "floating";
    horizontalRelativeFrom: "page" | "margin";
    verticalRelativeFrom: "page" | "paragraph";
    insets: {left: number; right: number; top: number; bottom: number};
  };
}

export interface RetainedParagraphBox {
  joinBorder?: boolean;
  borders: import("./odp-cell-borders.js").OdpCellBorders;
  padding: Partial<Record<"top" | "right" | "bottom" | "left", number>>;
}

export interface RetainedDropCap {
  lines: number;
  length: number | "word";
  distance: number;
  bold?: boolean | undefined;
  italic?: boolean | undefined;
  fontFamily?: DocxFontFamily | undefined;
  color?: string | undefined;
}

export interface RetainedLineMarker {
  points: {x: number; y: number; move: boolean; controls?: [{x: number; y: number}, {x: number; y: number}]}[];
  inset: number;
}

export interface RetainedLine {
  x1: number; y1: number; x2: number; y2: number;
  width: number; color: number; opacity: number; cap: number; dash: number[];
  startMarker?: RetainedLineMarker | undefined;
  endMarker?: RetainedLineMarker | undefined;
}

export interface RetainedTextBlocks {
  paragraphStyle?(snapshot: RetainedTextSnapshot, index: number): Promise<import("./rtf-styles.js").RtfStyle | undefined>;
  list?(snapshot: RetainedTextSnapshot, index: number): Promise<import("./rtf-lists.js").RtfList | undefined>;
  commentMarks?(snapshot: RetainedTextSnapshot, index: number): AsyncIterable<import("./retained-docx-comments.js").RetainedCommentMark>;
  notePart?(snapshot: RetainedTextSnapshot, kind: "footnote" | "endnote"): Promise<SofficeSnapshot | undefined>;
  readonly writerPageGeometry?: boolean;
  readonly propLineSpacingShrinksFirstLine?: boolean;
  readonly addExternalLeading?: boolean;
  readonly ignoreTabsAndBlanksForLineCalculation?: boolean;
  readonly applyTextAttrToEmptyLineAtEndOfParagraph?: boolean;
  readonly bodyTextOriginOffset?: number;
  /** Body glyph paint only; does not select DOCX widths or decoration origins. */
  readonly bodyGlyphOriginOffset?: number;
  readonly roundBodyFontHeight?: boolean;
  resolveFooterSequences?(pages: AsyncIterable<{block: number; row: number; section: number; sectionPage: number; page: number}>): Promise<{text: RetainedTextBlocks; snapshot: RetainedTextSnapshot} | undefined>;
  renumberFootnotes?(numbers: import("@poe-code/safe-fs/storage").IntegerTable, pageCount: number): Promise<{text: RetainedTextBlocks; snapshot: RetainedTextSnapshot}>;
  readonly slidesAndNotes?: boolean;
  readonly documentKeywords?: {position: number; size: number} | undefined;
  readonly documentSubject?: {position: number; size: number} | undefined;
  readonly documentAuthor?: {position: number; size: number} | undefined;
  resolveBookmarkReferences?(): Promise<{text: RetainedTextBlocks; snapshot: RetainedTextSnapshot} | undefined>;
  recordBookmarkPage?(name: {position: number; size: number}, page: number, label: string): Promise<void>;
  bookmarks?(snapshot: RetainedTextSnapshot, index: number): AsyncIterable<{offset: number; name: {position: number; size: number}}>;
  bookmarkRanges?(snapshot: RetainedTextSnapshot, index: number): AsyncIterable<import("./retained-docx-bookmarks.js").RetainedBookmark>;
  comments?(snapshot: RetainedTextSnapshot, index: number): AsyncIterable<import("./retained-docx-comments.js").RetainedComment>;
  readonly stories?: DocxStories<{position: number; size: number}> | undefined;
  sectionStories?(index: number): Promise<DocxStories<{position: number; size: number}> | undefined>;
  pageBorders?: DocxPageBorders;
  sectionPageBorders?(index: number): Promise<DocxPageBorders | undefined>;
  readonly doNotExpandShiftReturn?: boolean;
  readonly justifyLinesWithShrinking?: boolean;
  readonly defaultTabStop?: number;
  readonly alignTabStopPosition?: boolean;
  readonly defaultFont?: Pick<DocxStoryStyle, "size" | "fontFamily" | "bold" | "italic">;
  readonly addParagraphSpacing?: boolean;
  readonly addParaTableSpacing?: boolean;
  readonly pageBackground?: string | undefined;
  pageBackgroundAt?(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined>;
  notesPageSizeAt?(snapshot: RetainedTextSnapshot, index: number): Promise<{width: number; height: number} | undefined>;
  readonly pageSize?: DocxPageSize;
  readonly pageNumberStart?: number | undefined;
  readonly pageNumberFormat?: string | undefined;
  pageSizeAt?(snapshot: RetainedTextSnapshot, index: number): Promise<DocxPageSize>;
  pageNumberFormatAt?(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined>;
  pageNumberStartAt?(snapshot: RetainedTextSnapshot, index: number): Promise<number | undefined>;
  readonly hasAlignedTextFrames?: boolean;
  readonly hasKeepNext?: boolean;
  pageBreakBefore?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  keepNext?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  textFrame?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedTextFrame | undefined>;
  paragraphBox?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedParagraphBox | undefined>;
  dropCap?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedDropCap | undefined>;
  paragraphFill?(snapshot: RetainedTextSnapshot, index: number): Promise<string | undefined>;
  endnoteSeparator?(snapshot: RetainedTextSnapshot, index: number): Promise<number | undefined>;
  paragraphSpacing?(snapshot: RetainedTextSnapshot, index: number): Promise<{before: number | undefined; beforeAuto?: boolean | undefined; after: number | undefined; afterAuto?: boolean | undefined; context?: {style: bigint; enabled: boolean} | undefined}>;
  paragraphFont?(snapshot: RetainedTextSnapshot, index: number): Promise<{size: number | undefined; bold: boolean; italic: boolean; sourceFontFamily?: string | undefined}>;
  bottomBorder?(snapshot: RetainedTextSnapshot, index: number): Promise<DocxParagraphBorder | undefined>;
  tabStops?(snapshot: RetainedTextSnapshot, index: number, width: number): Promise<DocxTabStop[]>;
  indent?(snapshot: RetainedTextSnapshot, index: number): Promise<DocxIndent | undefined>;
  lineSpacing?(snapshot: RetainedTextSnapshot, index: number): Promise<DocxLineSpacing | undefined>;
  readonly hasKeepLines?: boolean;
  snapToGrid?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  suppressLineNumbers?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  paragraphMarkHidden?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  widowControl?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  keepLines?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  footnotes?(snapshot: RetainedTextSnapshot, index: number): Promise<FootnoteLine<RetainedImage>[]>;
  textAlignment?(snapshot: RetainedTextSnapshot, index: number): Promise<import("./docx-text-alignment.js").DocxTextAlignment | undefined>;
  alignment?(snapshot: RetainedTextSnapshot, index: number): Promise<"left" | "center" | "right" | "both" | "distribute" | undefined>;
  centerLastLine?(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  direction?(snapshot: RetainedTextSnapshot, index: number): Promise<"ltr" | "rtl">;
  pageBreak?(snapshot: RetainedTextSnapshot, index: number): Promise<"always" | "before" | "column" | undefined>;
  styles?(snapshot: RetainedTextSnapshot, index: number): AsyncIterable<{ rtfCharacterStyle?: import("./rtf-styles.js").RtfStyle | undefined; characterBoldReset?: boolean | undefined; boldReset?: boolean | undefined; trackedChange?: import("./rtf-revisions.js").RtfRevision<SofficeSnapshot> | undefined; noteId?: number | undefined; noteKind?: "footnote" | "endnote" | undefined; formTextBoundary?: "start" | "end" | undefined; dropdown?: {selection: number; choices: SofficeSnapshot; value: SofficeSnapshot} | undefined; checkbox?: boolean | undefined; checkboxField?: Partial<Record<"name" | "Help" | "Hint", SofficeSnapshot>> | undefined; textBox?: import("./docx-text-box.js").RetainedTextBox | undefined; start: number; length: number; portionStart?: number | undefined; bold: boolean; odtControl?: RetainedTextControl | undefined; textControl?: {value: SofficeSnapshot; description?: SofficeSnapshot | undefined; checked?: boolean | undefined} | undefined; contentControl?: RetainedContentControl | undefined; placeholder?: boolean | undefined; placeholderField?: {value: SofficeSnapshot; description?: SofficeSnapshot | undefined} | undefined; baselineReset?: boolean | undefined; hidden?: boolean | undefined; characterStyle?: number | undefined; characterStyleColor?: boolean | undefined; characterStyleSize?: boolean | undefined; characterStyleSizeCs?: boolean | undefined; characterStyleFont?: boolean | undefined; characterStyleFontAsian?: boolean | undefined; characterStyleFontCs?: boolean | undefined; characterStyleUnderline?: boolean | undefined; characterStyleUnderlineColor?: boolean | undefined; underlineWordMode?: boolean | undefined; characterStyleBold?: boolean | undefined; characterStyleBoldCs?: boolean | undefined; characterStyleItalic?: boolean | undefined; characterStyleItalicCs?: boolean | undefined; characterStyleKerning?: boolean | undefined; characterStyleSpacing?: boolean | undefined; characterStyleScale?: boolean | undefined; characterStyleCombine?: boolean | undefined; characterStyleShading?: boolean | undefined; characterStyleBorder?: boolean | undefined; characterStyleStrike?: boolean | undefined; characterStyleHidden?: boolean | undefined; characterStyleCaps?: boolean | undefined; characterStyleImprint?: boolean | undefined; characterStyleEmboss?: boolean | undefined; characterStyleShadow?: boolean | undefined; characterStyleEmphasis?: boolean | undefined; characterStyleSmallCaps?: boolean | undefined; characterStyleOutline?: boolean | undefined; characterStyleRotation?: boolean | undefined; characterStyleVerticalAlign?: boolean | undefined; characterStyleLanguage?: boolean | undefined; characterStyleLanguageAsian?: boolean | undefined; characterStyleLanguageComplex?: boolean | undefined; italic: boolean; rotation?: boolean | 270 | undefined; outline?: boolean | undefined; border?: DocxRunBorder | undefined; borderNone?: boolean | undefined; caps?: boolean | undefined; smallCaps?: boolean | undefined; turkishCase?: boolean | undefined; language?: string | undefined; languageAsian?: string | undefined; languageComplex?: string | undefined; imprint?: boolean | undefined; shadow?: boolean | undefined; emboss?: boolean | undefined; autoKerning?: boolean | undefined; rtfNoLigatures?: boolean | undefined; emphasis?: number | undefined; ruby?: import("./docx-ruby.js").DocxRuby | undefined; combineBrackets?: string | undefined; combine?: boolean | undefined; horizontalScale?: number | undefined; characterSpacing?: number | undefined; spaceExpansion?: number | undefined; preserveSpace?: boolean | undefined; fontFamily?: DocxFontFamily | undefined; sourceFontFamily?: string | undefined; strikeWords?: boolean | undefined; strike?: boolean | "double" | "bold" | "/" | "X"; fontStrike?: boolean | undefined; overline?: boolean | "wave" | "double-wave" | "dotted" | "dash" | "long-dash" | "dot-dash" | "dot-dot-dash" | "bold" | "double" | undefined; overlineColor?: string | undefined; overlineWords?: boolean | undefined; underline?: number | undefined; underlineTab?: boolean; revision?: boolean | undefined; underlineOffset?: number | undefined; underlineColor?: string | undefined; color?: string | undefined; automaticTextColor?: boolean | undefined; highlight?: boolean | string | undefined; shading?: string | false | undefined; tabShading?: string | undefined; fontFamilyAsian?: string | undefined; languageCs?: string | undefined; fontFamilyCs?: string | undefined; boldCs?: boolean | undefined; italicCs?: boolean | undefined; sizeCs?: number | undefined; size?: number | undefined; baselineRise?: number | undefined; position?: number | undefined; presentationMarker?: boolean; markerAdvance?: number | undefined; escapementSize?: number | undefined; citationSize?: number | undefined; customNoteLabel?: string | undefined; endnote?: (NonNullable<Exclude<FootnoteLine, string>["content"]> & {id: number; source?: number}) | undefined; footnoteReference?: boolean | undefined; noteLabel?: boolean | undefined; verticalAlign?: "superscript" | "subscript" | undefined; uri?: {position: number; size: number; source?: number | undefined} | undefined; tooltip?: SofficeSnapshot | undefined; targetFrame?: SofficeSnapshot | undefined; bibliographyIdentifier?: SofficeSnapshot | undefined; documentField?: import("./docx-body-fields.js").DocxDocumentField | undefined; pageField?: false | "PAGE" | "NUMPAGES" | undefined; odtPageField?: import("./odt-page-field.js").OdtPageField | undefined; pageFieldFormat?: string | undefined; pageFieldSource?: number | undefined; math?: DocxMathBox | undefined; textFrame?: {id: number; width: number; height: number} | undefined; image?: RetainedImage | undefined }>;
  line?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedLine | undefined>;
  ellipse?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedEllipse | undefined>;
  rectangle?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedRectangle | undefined>;
  image?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedImage | undefined>;
  table?(snapshot: RetainedTextSnapshot, index: number): Promise<RetainedTable | undefined>;
  outline?(snapshot: RetainedTextSnapshot, index: number): Promise<{level: number; title: AsyncIterable<Uint8Array>} | undefined>;
  pageOutline?(snapshot: RetainedTextSnapshot, index: number): Promise<AsyncIterable<Uint8Array> | undefined>;
  isHeading(snapshot: RetainedTextSnapshot, index: number): Promise<boolean>;
  streamBlock(snapshot: RetainedTextSnapshot, index: number, range?: { readonly start: number; readonly length: number }): AsyncIterable<Uint8Array>;
}

export interface RetainedTable {
  readonly rows: number;
  readonly columns: number;
  readonly headerRows?: number;
  /** Size ordinary rows from Writer font metrics without a synthetic minimum. */
  readonly cellLineMetrics?: "writer";
  readonly cellBorderModel?: "separating" | "collapsing" | undefined;
  readonly borders?: DocxTableBorders | undefined;
  cellBorders?(row: number, column: number): Promise<import("./odp-cell-borders.js").OdpCellBorders>;
  readonly columnWidths?: number[] | undefined;
  readonly indent?: number;
  readonly bidiVisual?: boolean;
  readonly alignment?: "left" | "center" | "right";
  images?(row: number, column: number): AsyncIterable<RetainedImage & {readonly textOffset: number; readonly paragraph: number; readonly source: number}>;
  sourceParagraphs?(row: number, column: number): AsyncIterable<{list?: (RetainedDocxList & {markerStyle: DocxStoryStyle}) | undefined; tabStops?: DocxTabStop[]; direction: "ltr" | "rtl"; leftIndent?: number; firstLineIndent?: number; rightIndent?: number; bookmarks?: AsyncIterable<import("./retained-docx-bookmarks.js").RetainedBookmark>; notes?: FootnoteLine<RetainedImage>[]; size?: number | undefined; sourceFontFamily?: string | undefined; before: number | undefined; after: number | undefined; lineSpacing?: DocxLineSpacing | undefined; alignment: "left" | "center" | "right" | "both"; text: AsyncIterable<Uint8Array>; styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>}>;
  paragraphs?(row: number, column: number, width: number): AsyncIterable<{spaceTwips?: number; comments?: AsyncIterable<import("./retained-docx-comments.js").RetainedComment & {x?: number | undefined}>; direction?: "ltr" | "rtl"; tabWidth?: (offset: number) => Promise<{width: number; decimal: number}>; tabStops?: DocxTabStop[]; defaultTabStop?: number | undefined; tabOffset?: number; shaped?: CellShapedLine | {width: number; glyphs: DocxShapedGlyph[]; segments: () => AsyncGenerator<{line: CellShapedLine; left: number; end: number}>} | undefined; left: number; top: number; height?: number; minimumCellHeight?: number | undefined; continuation?: boolean; inset?: number; text: AsyncIterable<Uint8Array>; styles: ReturnType<NonNullable<RetainedTextBlocks["styles"]>>}>;
  cells(row: number): Promise<number>;
  colSpan?(row: number, column: number): Promise<number>;
  /** Zero reserves a cell covered by a vertical merge. */
  rowSpan?(row: number, column: number): Promise<number>;
  vertical?(row: number, column: number): Promise<DocxCellVertical | undefined>;
  sharedBottomMargin?(row: number): Promise<number | undefined>;
  direction?(row: number, column: number): Promise<"tbRl" | "btLr" | undefined>;
  fill?(row: number, column: number): Promise<string | undefined>;
  /** Editable layers, separate from the composited fill used for painting. */
  readonly background?: string | undefined;
  cellBackground?(row: number, column: number): Promise<string | undefined>;
  minimumRowHeight?(row: number): Promise<number>;
  /** Collapsed-row content inset; authored cell margins remain unchanged. */
  sharedTopMargin?(row: number): Promise<number | undefined>;
  exactRowHeight?(row: number): Promise<number | undefined>;
  isText?(row: number, column: number): Promise<boolean>;
  isNumeric?(row: number, column: number): Promise<boolean>;
  comments?(row: number, column: number): AsyncIterable<import("./retained-docx-comments.js").RetainedComment>;
  styles?(row: number, column: number): ReturnType<NonNullable<RetainedTextBlocks["styles"]>>;
  alignments?(row: number, column: number): AsyncIterable<{start: number; factor: number}>;
  streamCell(row: number, column: number): AsyncIterable<Uint8Array>;
}

export interface RetainedImage {
  readonly textFrame?: number | undefined;
  readonly frameShadow?: import("./odt-picture-shadow.js").OdtPictureShadow | undefined;
  readonly drawGlow?: import("./odt-picture-glow.js").OdtPictureGlow | undefined;
  readonly drawShadow?: import("./odt-picture-draw-shadow.js").OdtPictureDrawShadow | undefined;
  readonly frameBorders?: import("./odp-cell-borders.js").OdpCellBorders | undefined;
  readonly framePadding?: import("./odt-image.js").OdtImageMargins | undefined;
  /** Picture opacity from 0 to 1, independent of the decoded pixels. */
  readonly opacity?: number | undefined;
  readonly gamma?: number | undefined;
  /** DrawingML contrast in thousandths of a percent. */
  readonly contrast?: number | undefined;
  /** DrawingML brightness in thousandths of a percent. */
  readonly brightness?: number | undefined;
  readonly duotone?: readonly [number, number] | undefined;
  /** Explicit DrawingML PNG source/destination RGB colors and optional byte alpha. */
  readonly colorReplacement?: readonly [from: number, to: number, alpha?: number] | undefined;
  readonly colorInversion?: boolean | undefined;
  readonly colorMode?: "greyscale" | "mono" | "watermark" | undefined;
  /** Authored DrawingML bilevel threshold in thousandths of a percent. */
  readonly monochromeThreshold?: number | undefined;
  readonly blue?: number | undefined;
  readonly chart?: {readonly theme?: SofficeSnapshot | undefined} | undefined;
  /** Editable Draw stroke width in millimeters and opacity in percent. */
  readonly stroke?: {readonly width: number; readonly color: number; readonly opacity: number; readonly preset?: keyof typeof import("./docx-image-effects.js").docxPictureDashes | undefined} | undefined;
  /** Editable Writer border width in points. */
  readonly border?: {readonly width: number; readonly color: number} | undefined;
  /** Editable Draw glow radius in millimeters and transparency in percent. */
  readonly glow?: {readonly radius: number; readonly color: number; readonly transparency: number} | undefined;
  /** Editable soft-edge radius in millimeters; zero still has Draw identity. */
  readonly softEdgeRadius?: number | undefined;
  /** Editable outer shadow offsets and blur radius in millimeters, opacity in percent. */
  readonly shadow?: {readonly x: number; readonly y: number; readonly color: number; readonly opacity: number; readonly blur: number} | undefined;
  readonly margins?: import("./odt-image.js").OdtImageMargins | undefined;
  readonly continues?: boolean | undefined;
  readonly uri?: SofficeSnapshot | undefined;
  readonly alt?: {readonly position: number; readonly size: number} | undefined;
  readonly name?: SofficeSnapshot | undefined;
  readonly title?: {readonly position: number; readonly size: number} | undefined;
  readonly description?: {readonly position: number; readonly size: number} | undefined;
  /** ODT floating character anchor: rightward from the cursor, upward from its bottom. */
  readonly characterPosition?: {readonly x: number; readonly y: number} | undefined;
  readonly pagePosition?: {readonly pageNumber?: number; readonly x: number; readonly y: number; readonly horizontalRelativeFrom?: "page" | "margin" | "paragraph"; readonly verticalRelativeFrom?: "page" | "paragraph"; readonly behindText?: boolean; readonly wrapTopAndBottom?: boolean; readonly wrapBothSides?: boolean; readonly wrapLeft?: boolean; readonly wrapRight?: boolean; readonly wrapDynamic?: boolean; readonly fullContour?: boolean; readonly contour?: readonly {x: number; y: number}[]} | undefined;
  readonly crop?: readonly [left: number, top: number, right: number, bottom: number] | undefined;
  readonly rotation?: number;
  readonly flipHorizontal?: boolean;
  readonly flipVertical?: boolean;
  readonly position: number;
  readonly size: number;
  readonly width: number;
  readonly height: number;
}

export interface RetainedEllipse {
  readonly open: boolean;
  /** Optional sector center, then arc start and cubic Bézier segments in page coordinates. */
  readonly points: readonly {x: number; y: number}[];
  readonly fill?: number | undefined;
  readonly stroke?: {color: number; width: number; opacity: number; dash: number[]; lineJoin: number; cap: number} | undefined;
  readonly opacity: number;
}

export interface RetainedRectangle {
  readonly cap: number;
  readonly cornerRadius: number;
  readonly lineJoin: number;
  readonly dash: number[];
  readonly corners?: readonly {x: number; y: number}[] | undefined;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly color: number;
  readonly opacity: number;
  readonly stroke: number;
  readonly strokeWidth: number;
  readonly strokeOpacity: number;
}

/** Editable control values and metadata remain in caller storage. */
export interface RetainedContentControl {value: SofficeSnapshot; choices?: SofficeSnapshot | undefined; dateFormat?: SofficeSnapshot | undefined; selectionOnly?: boolean | undefined; description?: SofficeSnapshot | undefined}

export interface RetainedTextControl {source: number; plain: boolean; checkbox?: {checked: boolean; checkedState?: string; uncheckedState?: string}; listItems?: SofficeSnapshot; combo?: boolean; date?: boolean; picture?: boolean; "current-date"?: SofficeSnapshot; "date-format"?: SofficeSnapshot; "date-rfc-language-tag"?: SofficeSnapshot; alias?: SofficeSnapshot; tag?: SofficeSnapshot; id?: SofficeSnapshot}
