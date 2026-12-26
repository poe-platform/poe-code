import { Bitmap } from 'pureimage/dist/bitmap.js';
import { Context } from 'pureimage/dist/context.js';
import { Path2D } from 'pureimage/dist/path2d.js';
import { ImageData } from 'pureimage/dist/imagedata.js';
import { encodePNGToStream } from 'pureimage/dist/image.js';
import { Point, calc_min_bounds } from 'pureimage/dist/point.js';
import { DOMMatrix } from '@napi-rs/canvas/geometry.js';

// PDF.js mutates the returned matrix; PureImage returns just its six fields.
const getTransform = Context.prototype.getTransform;
Context.prototype.getTransform = function () {
  const { a, b, c, d, e, f } = getTransform.call(this);
  return new DOMMatrix([a, b, c, d, e, f]);
};

// PureImage rounds inverse-transformed coordinates before scaling into the source,
// losing half a source pixel at enlarged edges. Sample destination pixel centers
// and round down only after mapping into the source image's pixel grid.
Context.prototype.drawImagePixels = function (bitmap, sx, sy, sw, sh, dx, dy, dw, dh) {
  if (![sx, sy, sw, sh, dx, dy, dw, dh].every(Number.isFinite) || !sw || !sh || !dw || !dh) return;
  if (sw < 0) { sx += sw; sw = -sw; }
  if (sh < 0) { sy += sh; sh = -sh; }
  if (dw < 0) { dx += dw; dw = -dw; }
  if (dh < 0) { dy += dh; dh = -dh; }
  const bounds = calc_min_bounds([
    new Point(dx, dy), new Point(dx + dw, dy),
    new Point(dx + dw, dy + dh), new Point(dx, dy + dh),
  ].map(point => this._transform.transformPoint(point)));
  const inverse = this._transform.cloneTransform();
  inverse.invert();
  if (!inverse.getMatrix().every(Number.isFinite)) return;
  const left = Math.max(0, Math.floor(bounds.x1)), top = Math.max(0, Math.floor(bounds.y1));
  const right = Math.min(this.canvas.width, Math.ceil(bounds.x2)), bottom = Math.min(this.canvas.height, Math.ceil(bounds.y2));
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const point = inverse.transformPoint(new Point(x + 0.5, y + 0.5));
      const u = (point.x - dx) / dw, v = (point.y - dy) / dh;
      if (u < 0 || u >= 1 || v < 0 || v >= 1) continue;
      const sourceX = Math.floor(sx + u * sw), sourceY = Math.floor(sy + v * sh);
      if (sourceX < 0 || sourceX >= bitmap.width || sourceY < 0 || sourceY >= bitmap.height) continue;
      // Reuse PureImage's clip, alpha, and compositing-layer handling.
      this.fillPixelWithColor(x, y, bitmap.getPixelRGBA(sourceX, sourceY));
    }
  }
};

// PureImage has no dash rasterizer. PDF.js otherwise silently skips its dash operator.
Context.prototype.setLineDash = function (segments) {
  if (segments.some(value => value > 0)) throw new Error('Dashed strokes are unsupported by the PDF.js JavaScript canvas');
};
Context.prototype.getLineDash = function () { return []; };

export function createCanvas(width, height) {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width < 0 || height < 0) {
    throw new RangeError('Invalid canvas dimensions');
  }
  // Resizing starts transparent; the constructor paints every pixel opaque black.
  const canvas = new Bitmap(width, 0);
  canvas.height = height;
  return canvas;
}

export { DOMMatrix, Path2D, ImageData, encodePNGToStream };
