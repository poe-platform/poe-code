import { loadNative } from './native-loader.cjs';
let native;

function validateNumbers(options) {
  if (options.oem !== undefined && (!Number.isInteger(options.oem) || options.oem < 0 || options.oem > 3)) throw new TypeError('oem must be an integer between 0 and 3');
  if (options.psm !== undefined && (!Number.isInteger(options.psm) || options.psm < 0 || options.psm > 13)) throw new TypeError("psm must be an integer between 0 and 13");
  for (const [name, value] of Object.entries({ dpi: options.dpi, maxPages: options.maxPages, ...options.limits })) {
    if (value !== undefined && (!Number.isInteger(value) || value <= 0 || value > 0xffffffff)) {
      throw new TypeError(`${name} must be a positive integer no greater than 4294967295`);
    }
  }
}

export function parseTesseract(args) {
  native ??= loadNative();
  return native.parseTesseract(args);
}

export function parseOcrmypdf(args) {
  native ??= loadNative();
  try {
    return native.parseOcrmypdf(args);
  } catch (error) {
    error.exitCode = error.code === 'InvalidArg' ? 1 : 2;
    throw error;
  }
}

export async function recognize(image, { signal, ...options } = {}) {
  signal?.throwIfAborted();
  validateNumbers(options);
  native ??= loadNative();
  const cancellation = new native.Cancellation();
  const cancel = () => cancellation.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await native.recognize(image, options, cancellation);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export async function recognizePdf(pdf, { signal, skipText = false, forceOcr = false, deskew = false, redoOcr, pages, rotatePages, rotatePagesThreshold, clean, cleanFinal, removeBackground, oversample, imageDpi, outputType = "pdfa", optimize = 1, jpegQuality = 0, pngQuality = 0, jbig2Lossy = false, jbig2PageGroupSize = 0, jbig2Threshold = 0.85, maxPages = 100, title, author, subject, keywords, ...options } = {}) {
  signal?.throwIfAborted();
  validateNumbers({ ...options, maxPages });
  if (imageDpi !== undefined && (!Number.isInteger(imageDpi) || imageDpi < 1 || imageDpi > 5000)) throw new TypeError('imageDpi must be an integer between 1 and 5000');
  oversample ??= options.dpi ?? 0;
  if (!Number.isInteger(oversample) || oversample < 0 || oversample > 5000) throw new TypeError('oversample must be an integer between 0 and 5000');
  if (!Number.isInteger(optimize) || optimize < 0 || optimize > 3) throw new TypeError('optimize must be an integer between 0 and 3');
  for (const [name, value] of Object.entries({ jpegQuality, pngQuality })) {
    if (!Number.isInteger(value) || value < 0 || value > 100) throw new TypeError(`${name} must be an integer between 0 and 100`);
  }
  if (!Number.isInteger(jbig2PageGroupSize) || jbig2PageGroupSize < 0 || jbig2PageGroupSize > 10000) throw new TypeError('jbig2PageGroupSize must be an integer between 0 and 10000');
  if (!Number.isFinite(jbig2Threshold) || jbig2Threshold < 0.4 || jbig2Threshold > 0.9) throw new TypeError('jbig2Threshold must be between 0.4 and 0.9');
  if (optimize > 0 && jbig2Lossy) throw new Error('JBIG2 encoding is unavailable in the sandboxed OCR engine');
  if (!['auto', 'pdf', 'pdfa', 'pdfa-1', 'pdfa-2', 'pdfa-3', 'none'].includes(outputType)) throw new TypeError('Invalid PDF output type');
  native ??= loadNative();
  const cancellation = new native.Cancellation();
  const cancel = () => cancellation.cancel();
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await native.recognizePdf(pdf, options, { skipText, forceOcr, deskew, redoOcr, pages, rotatePages, rotatePagesThreshold, clean, cleanFinal, removeBackground, oversample, imageDpi, outputType, optimize, jpegQuality, pngQuality, jbig2Lossy, jbig2PageGroupSize, jbig2Threshold, maxPages, title, author, subject, keywords }, cancellation);
    signal?.throwIfAborted();
    return result;
  } catch (error) {
    signal?.throwIfAborted();
    if (error && typeof error === 'object') {
      const message = String(error.message);
      error.exitCode = message === 'Additional languages require model bytes' || message.startsWith('Missing OCR language') || message.startsWith('Missing OCR sublanguage') || message.startsWith('Could not initialize OCR model') ? 3
        : message.startsWith('Invalid OCR configuration') || message.startsWith('Unsupported OCR configuration') || message.endsWith('Tesseract model configuration') ? 9
        : message.includes('already contains text') ? 6
        : message.startsWith('Encrypted PDF') ? 8
        : message.startsWith('PDF/A') ? 10
        : message.startsWith('Invalid input image') || message.startsWith('Invalid PDF') || message.startsWith('Cannot inspect PDF') ? 2
        : message.startsWith('OCR recognition') ? 7 : 15;
    }
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
  }
}

export function modelSublanguages(model) {
  native ??= loadNative();
  return native.modelSublanguages(model);
}

/** Upstream renderer configs; custom files are supplied as contents in options.config. */
export const tesseractConfigs = Object.freeze({
  txt: 'tessedit_create_txt 1', tsv: 'tessedit_create_tsv 1',
  hocr: 'tessedit_create_hocr 1', pdf: 'tessedit_create_pdf 1',
  alto: 'tessedit_create_alto 1', page: 'tessedit_create_page_xml 1',
  makebox: 'tessedit_create_boxfile 1', lstmbox: 'tessedit_create_lstmbox 1',
  wordstrbox: 'tessedit_create_wordstrbox 1', unlv: 'tessedit_write_unlv 1',
  'get.images': 'tessedit_write_images 1',
});

/** Resolve a CLI image list through the caller's bounded filesystem reader. */
export async function readTesseractImages(bytes, read, maxBytes = 64 << 20) {
  native ??= loadNative();
  let remaining = maxBytes - bytes.length;
  if (remaining < 0) throw new Error('OCR input byte limit exceeded');
  const names = native.imageList(bytes);
  if (!names) return bytes;
  const images = [];
  for (const name of names) {
    if (remaining <= 0) throw new Error('OCR input byte limit exceeded');
    const image = await read(name, remaining);
    remaining -= image.length;
    if (remaining < 0) throw new Error('OCR input byte limit exceeded');
    images.push(image);
  }
  return images;
}
