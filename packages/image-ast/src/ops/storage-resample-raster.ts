import type { ImageByteStorage, StoredRgbaImage } from "../codecs/png-storage.js";
import { Pixels, Output } from "./storage-raster.js";

/** Resampling reads full-depth samples while retaining the bounded RGBA cache. */
export class ResamplePixels extends Pixels {
  readonly maximum: number;
  private readonly values = [0, 0, 0, 0];
  private readonly samples?: Pixels;
  constructor(image: StoredRgbaImage, storage: ImageByteStorage, signal: AbortSignal) {
    super(image, storage, signal);
    this.maximum = image.storedData16 ? 65535 : 255;
    if (image.storedData16) this.samples = new Pixels({ ...image, position: image.storedData16.position, width: image.width * 2 }, storage, signal);
  }
  async sample(index: number): Promise<readonly number[]> {
    if (this.samples) {
      const rg = await this.samples.pixel(index * 2), ba = await this.samples.pixel(index * 2 + 1);
      this.values[0] = rg & 65535; this.values[1] = rg >>> 16;
      this.values[2] = ba & 65535; this.values[3] = ba >>> 16;
    } else {
      const pixel = await this.pixel(index);
      for (let c = 0; c < 4; c++) this.values[c] = pixel >>> (8 * c) & 255;
    }
    return this.values;
  }
}

/** Every retained 16-bit intermediate is charged to the caller's storage. */
export class ResampleOutput {
  readonly image: StoredRgbaImage;
  private readonly preview: Output;
  private readonly samples?: Uint16Array;
  private used = 0;
  private written = 0;
  constructor(image: StoredRgbaImage, width: number, height: number, private readonly backing: ImageByteStorage, private readonly cancellation: AbortSignal) {
    this.preview = new Output(image, width, height, backing, cancellation);
    this.image = this.preview.image;
    if (image.storedData16) {
      const length = width * height * 4, position = backing.allocate(length * 2);
      if (!Number.isSafeInteger(position) || position < 0 || !Number.isSafeInteger(position + length * 2)) throw new RangeError("Invalid image backing allocation");
      this.image = { ...this.image, storedData16: { position, length } };
      this.samples = new Uint16Array(2048);
    }
  }
  async pixel(r: number, g: number, b: number, a: number): Promise<void> {
    this.cancellation.throwIfAborted();
    if (this.samples) {
      this.samples[this.used++] = r; this.samples[this.used++] = g; this.samples[this.used++] = b; this.samples[this.used++] = a;
      if (this.used === this.samples.length) await this.flushSamples();
      await this.preview.pixel(Math.round(r / 257), Math.round(g / 257), Math.round(b / 257), Math.round(a / 257));
    } else await this.preview.pixel(r, g, b, a);
  }
  private async flushSamples(): Promise<void> {
    this.cancellation.throwIfAborted();
    if (this.used) await this.backing.write(this.image.storedData16!.position + this.written, new Uint8Array(this.samples!.buffer, 0, this.used * 2), { signal: this.cancellation });
    this.cancellation.throwIfAborted();
    this.written += this.used * 2; this.used = 0;
  }
  async finish(): Promise<StoredRgbaImage> {
    await this.flushSamples();
    await this.preview.finish();
    return this.image;
  }
}
