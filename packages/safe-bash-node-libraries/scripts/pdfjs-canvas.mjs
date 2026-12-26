import { Bitmap } from 'pureimage/dist/bitmap.js';
import { Context } from 'pureimage/dist/context.js';
import { Path2D } from 'pureimage/dist/path2d.js';
import { ImageData } from 'pureimage/dist/imagedata.js';
import { encodePNGToStream } from 'pureimage/dist/image.js';
import { DOMMatrix } from '@napi-rs/canvas/geometry.js';

// PDF.js mutates the returned matrix; PureImage returns just its six fields.
const getTransform = Context.prototype.getTransform;
Context.prototype.getTransform = function () {
  const { a, b, c, d, e, f } = getTransform.call(this);
  return new DOMMatrix([a, b, c, d, e, f]);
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
