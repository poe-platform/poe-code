import type { PdfLinkAnnotation, PdfRect } from "../ast.js";
import type { ExtractTextOptions } from "./text.js";

/** Poppler associates whole words with the last enclosing annotation, allowing
 * two points of font-metric slack. Annotation identity, not URI equality, ends a link. */
export function inlineLinkAt(box: PdfRect, options: Pick<ExtractTextOptions, "inlineLinks" | "textTransform">): PdfLinkAnnotation | undefined {
  let match: PdfLinkAnnotation | undefined;
  for (const link of options.inlineLinks ?? []) {
    let [x0, y0, x1, y1] = link.rect;
    if (options.textTransform) {
      const [a, b, c, d, e, f] = options.textTransform;
      [x0, y0, x1, y1] = [a * x0 + c * y0 + e, b * x0 + d * y0 + f, a * x1 + c * y1 + e, b * x1 + d * y1 + f];
    }
    if (Math.min(x0, x1) < box[0] + 2 && box[2] - 2 < Math.max(x0, x1)
      && Math.min(y0, y1) < box[1] + 2 && box[3] - 2 < Math.max(y0, y1)) match = link;
  }
  return match;
}

export function inlineLinkText(link: PdfLinkAnnotation | undefined): string {
  if (link?.uri === undefined || link.destinationPage !== undefined || link.remoteDestinationPage !== undefined) return "";
  let text = " [";
  for (const character of link.uri) {
    const code = character.charCodeAt(0);
    text += code >= 7 && code <= 15 && code !== 9 || code === 27 || code === 127 ? "?" : character;
  }
  return text + "]";
}
