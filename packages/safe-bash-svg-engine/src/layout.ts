export interface SvgRenderOptions {
  readonly signal?: AbortSignal;
  /** Admit owned working storage before allocation. The caller retains these
   * reservations until it has consumed the returned bytes, including failures. */
  readonly onAllocation?: (bytes: number) => void;
  readonly exportId?: string;
  readonly stylesheet?: string;
  readonly acceptLanguage?: string;
  readonly sourceDateEpoch?: string;
  readonly keepImageData?: boolean;
  /** Total UTF-8 source and user stylesheet bytes; unlimited when omitted or Infinity. */
  readonly maxInputBytes?: number;
  /** Decoded attribute values and direct text per element; unlimited when omitted or Infinity. */
  readonly maxElementBytes?: number;
  /** XML nodes; unlimited when omitted or Infinity. */
  readonly maxNodes?: number;
  /** Drawing, page and embedded-image pixels; unlimited when omitted or Infinity. */
  readonly maxPixels?: number;
  readonly dpi?: number;
  readonly dpiX?: number;
  readonly dpiY?: number;
  readonly width?: string;
  readonly height?: string;
  readonly zoom?: number;
  readonly xZoom?: number;
  readonly yZoom?: number;
  readonly keepAspectRatio?: boolean;
  readonly pageWidth?: string;
  readonly pageHeight?: string;
  readonly left?: string;
  readonly top?: string;
  readonly backgroundColor?: string;
}

function isDecimal(value: string): boolean {
  let i = value[0] === "+" || value[0] === "-" ? 1 : 0;
  let digits = 0;
  while (value[i] !== undefined && value[i]! >= "0" && value[i]! <= "9") { i++; digits++; }
  if (value[i] === ".") {
    i++;
    while (value[i] !== undefined && value[i]! >= "0" && value[i]! <= "9") { i++; digits++; }
  }
  if (digits === 0) return false;
  if (value[i] === "e" || value[i] === "E") {
    i++;
    if (value[i] === "+" || value[i] === "-") i++;
    const start = i;
    while (value[i] !== undefined && value[i]! >= "0" && value[i]! <= "9") i++;
    if (i === start) return false;
  }
  return i === value.length;
}

export function svgLength(value: string | undefined, fallback: number, dpi = 96, relative?: number, fontSize = 16): number {
  if (value === undefined) return fallback;
  value = value.trim();
  const units: Record<string, number> = { px: 1, pt: dpi / 72, in: dpi, cm: dpi / 2.54, mm: dpi / 25.4, pc: dpi / 6, em: fontSize, ex: fontSize / 2 };
  const scale = units[value.slice(-2).toLowerCase()];
  const percent = value.endsWith("%");
  const decimal = scale !== undefined ? value.slice(0, -2) : percent ? value.slice(0, -1) : value;
  const number = Number(decimal);
  if (!isDecimal(decimal) || !Number.isFinite(number) || percent && relative === undefined) throw new SyntaxError(`Unsupported SVG length ${value}`);
  return number * (scale ?? (percent ? relative! / 100 : 1));
}

export function svgLayout(naturalWidth: number, naturalHeight: number, options: SvgRenderOptions) {
  const dpiX = options.dpiX ?? options.dpi ?? 96, dpiY = options.dpiY ?? options.dpi ?? 96;
  const zoomX = options.zoom ?? options.xZoom ?? 1, zoomY = options.zoom ?? options.yZoom ?? 1;
  if (![dpiX, dpiY, zoomX, zoomY, naturalWidth, naturalHeight].every(value => Number.isFinite(value) && value > 0)) throw new RangeError("Invalid SVG dimensions, DPI or zoom");
  if (options.zoom !== undefined && (options.xZoom !== undefined || options.yZoom !== undefined)) throw new SyntaxError("zoom cannot be combined with x-zoom or y-zoom");
  if ((options.pageWidth === undefined) !== (options.pageHeight === undefined)) throw new SyntaxError("Specify both page-width and page-height");
  const requestedWidth = options.width === undefined ? undefined : svgLength(options.width, 0, dpiX);
  const requestedHeight = options.height === undefined ? undefined : svgLength(options.height, 0, dpiY);
  for (const value of [requestedWidth, requestedHeight]) if (value !== undefined && !(value > 0)) throw new RangeError("SVG dimensions must be positive");
  let width = naturalWidth * zoomX, height = naturalHeight * zoomY;
  if (zoomX === 1 && zoomY === 1) {
    width = requestedWidth ?? (requestedHeight === undefined ? naturalWidth : naturalWidth * requestedHeight / naturalHeight);
    height = requestedHeight ?? (requestedWidth === undefined ? naturalHeight : naturalHeight * requestedWidth / naturalWidth);
  } else if (requestedWidth !== undefined && width > requestedWidth || requestedHeight !== undefined && height > requestedHeight) {
    width = requestedWidth ?? width;
    height = requestedHeight ?? height;
  }
  if (options.keepAspectRatio) {
    const scale = Math.min(width / (naturalWidth * zoomX), height / (naturalHeight * zoomY));
    width = naturalWidth * zoomX * scale;
    height = naturalHeight * zoomY * scale;
  }
  const pageWidth = svgLength(options.pageWidth, width, dpiX), pageHeight = svgLength(options.pageHeight, height, dpiY);
  const left = svgLength(options.left, 0, dpiX), top = svgLength(options.top, 0, dpiY);
  const maxPixels = options.maxPixels ?? Infinity;
  for (const [w, h] of [[width, height], [pageWidth, pageHeight]]) {
    const pixels = Math.ceil(w!) * Math.ceil(h!);
    if (!(w! > 0 && h! > 0) || !Number.isFinite(pixels) || pixels > maxPixels) throw new RangeError("SVG pixel limit exceeded");
  }
  // Page backgrounds have no element color for currentColor to inherit.
  const backgroundColor = options.backgroundColor?.trim().toLowerCase() === "currentcolor" ? undefined : options.backgroundColor;
  return { width, height, pageWidth, pageHeight, left, top, dpiX, dpiY, backgroundColor, scaleX: width / naturalWidth, scaleY: height / naturalHeight };
}
