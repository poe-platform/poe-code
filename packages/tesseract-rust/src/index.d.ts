export interface OcrLimits {
  maxInputBytes?: number;
  /** Aggregate limit for primary and secondary model bytes. */
  maxModelBytes?: number;
  maxPixels?: number;
  maxOutputBytes?: number;
  timeoutMs?: number;
}
export interface OcrOptions {
  /** Language identifiers joined by +. Primary model defaults to bundled eng. */
  language?: string;
  /** Bytes for the first requested language. */
  model?: Uint8Array;
  /** Secondary model bytes; referenced eng/osd default to bundled data. No host file reads. */
  sublanguages?: Readonly<Record<string, Uint8Array>>;
  psm?: number;
  /** Tesseract engine mode, 0–3. Legacy modes require compatible model components. */
  oem?: number;
  /** Config file contents: renderer flags, character whitelist/blacklist and interword spacing; 64 KiB total. */
  config?: readonly string[];
  /** UTF-8 dictionary contents (not paths); share the 64 KiB configuration budget. */
  userWords?: string;
  userPatterns?: string;
  /** Override image resolution; omitted uses metadata or native estimation. */
  dpi?: number;
  /** Source label for rendered page metadata; never read as a host path. */
  inputName?: string;
  /** One source label per input image, shared by its TIFF pages. Empty uses inputName. */
  inputNames?: readonly string[];
  limits?: OcrLimits;
  signal?: AbortSignal;
}
/** Validate embedded configuration and list the model's direct sublanguage dependencies. */
export function modelSublanguages(model: Uint8Array): string[];
export interface OcrResult {
  text: string;
  tsv: string;
  hocr: string;
  width: number;
  height: number;
  confidence: number;
  artifacts: { extension: string; data: Uint8Array }[];
  diagnostics: string;
}
export function recognize(image: Uint8Array | Uint8Array[], options?: OcrOptions): Promise<OcrResult>;
export interface PdfOcrOptions extends OcrOptions {
  skipText?: boolean;
  forceOcr?: boolean;
  deskew?: boolean;
  redoOcr?: boolean;
  pages?: string;
  rotatePages?: boolean;
  rotatePagesThreshold?: number;
  clean?: boolean;
  cleanFinal?: boolean;
  removeBackground?: boolean;
  oversample?: number;
  /** Input image resolution; overrides embedded PNG/JPEG density. */
  imageDpi?: number;
  /** Defaults to PDF/A-2b (`pdfa`); `pdf` keeps ordinary PDF output. */
  outputType?: "auto" | "pdf" | "pdfa" | "pdfa-1" | "pdfa-2" | "pdfa-3" | "none";
  optimize?: number;
  /** 0 selects the optimization level default; otherwise 1–100. */
  jpegQuality?: number;
  /** Palette fidelity, 0–100; 100 requires exact colors. */
  pngQuality?: number;
  /** Unavailable with optimization enabled: this runtime has no JBIG2 encoder. */
  jbig2Lossy?: boolean;
  jbig2PageGroupSize?: number;
  jbig2Threshold?: number;
  maxPages?: number;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
}
export interface PdfOcrResult { pdf: Uint8Array; text: string; pages: number; }
export function recognizePdf(pdf: Uint8Array, options?: PdfOcrOptions): Promise<PdfOcrResult>;
export const tesseractConfigs: Readonly<Record<string, string>>;
export interface TesseractLanguagesRequest { listLanguages: true; tessdataDir?: string; }
export interface TesseractRequest {
  tessdataDir?: string;
  input: string;
  output?: string;
  modelPath?: string;
  language: string;
  psm: number;
  oem: number;
  config: string[];
  userWords?: string;
  userPatterns?: string;
  /** Override image resolution; omitted uses metadata or native estimation. */
  dpi?: number;
  format: 'txt' | 'tsv' | 'hocr';
  outputBase: string;
  configFiles: string[];
}
/** Returns informational output or a request for the host to supply image/model bytes. */
export function parseTesseract(args: string[]): string | TesseractRequest | TesseractLanguagesRequest;
export interface OcrMyPdfRequest {
  input: string;
  output?: string;
  modelPath?: string;
  language: string;
  psm: number;
  oem: number;
  configFiles: string[];
  oversample: number;
  imageDpi?: number;
  forceOcr: boolean;
  deskew: boolean;
  redoOcr: boolean;
  pages?: string;
  rotatePages: boolean;
  rotatePagesThreshold: number;
  clean: boolean;
  cleanFinal: boolean;
  removeBackground: boolean;
  optimize: number;
  jpegQuality: number;
  pngQuality: number;
  jbig2Lossy: boolean;
  jbig2PageGroupSize: number;
  jbig2Threshold: number;
  outputType: "auto" | "pdf" | "pdfa" | "pdfa-1" | "pdfa-2" | "pdfa-3" | "none";
  skipText: boolean;
  sidecar?: string;
  title?: string;
  author?: string;
  subject?: string;
  keywords?: string;
  verbose: number;
}
export function parseOcrmypdf(args: string[]): string | OcrMyPdfRequest;

/** Read an image or newline-delimited image list with one aggregate byte budget. */
export function readTesseractImages(bytes: Uint8Array, read: (path: string, maxBytes: number) => Promise<Uint8Array>, maxBytes?: number): Promise<Uint8Array | Uint8Array[]>;
