/** Pull bounded codec chunks only while the guest readable side has capacity. */
export const zlibStreamsSource = String.raw`
for (const [name, direction, format] of zlibFormats) {
  class CodecStream extends builtins.stream.Transform {
    constructor(options = {}) {
      options ??= {};
      if (typeof options !== 'object') throw new TypeError('Expected compression options');
      for (const key of Object.keys(options)) if (!['level','chunkSize','dictionary','windowBits','strategy','params','highWaterMark','readableHighWaterMark','writableHighWaterMark','signal','autoDestroy','emitClose'].includes(key)) throw new TypeError('Unsupported compression stream option: ' + key);
      if (options.autoDestroy !== undefined && options.autoDestroy !== true) throw new TypeError('Compression streams require autoDestroy');
      const level = options.level ?? -1, chunkSize = options.chunkSize ?? 16384;
      if (!Number.isInteger(level) || level < -1 || level > 9) throw new RangeError('Invalid compression level');
      if (!Number.isSafeInteger(chunkSize) || chunkSize < 64) throw new RangeError('Invalid compression chunk size');
      const extended=codecOptions(options,format);
      super(options);
      this._codecOptions = [direction,format,level,chunkSize,extended];
      this._codecId = null; this._codecPending = null; this._codecWaiting = false; this._codecScheduled = false;
    }
    _construct(callback) {
      setImmediate(() => {
        if (this.destroyed) return callback();
        try { this._codecId = call('zlibOpen', ...this._codecOptions); }
        catch (error) { return callback(error); }
        callback();
      });
    }
    _transform(chunk, encoding, callback) {
      this._codecPending = {chunk,offset:0,final:false,callback}; this._codecPump();
    }
    _flush(callback) {
      this._codecPending = {chunk:Buffer.alloc(0),offset:0,final:true,callback}; this._codecPump();
    }
    _read(size) { super._read(size); this._codecPump(); }
    _codecPump() {
      if (this._codecScheduled || !this._codecPending || this._codecId === null || this.destroyed) return;
      this._codecScheduled = true;
      setImmediate(() => {
        this._codecScheduled = false;
        const pending = this._codecPending;
        if (this.destroyed || !pending) return;
        let data;
        try {
          if (!this._codecWaiting) {
            const chunk = pending.chunk.subarray(pending.offset, pending.offset + 65536);
            pending.offset += chunk.length;
            call('zlibPush', this._codecId, Array.from(chunk), pending.final);
            this._codecWaiting = true;
          }
          data = call('zlibNext', this._codecId);
        } catch (error) {
          this._codecPending = null; this._codecWaiting = false; pending.callback(error); return;
        }
        if (data === null) {
          this._codecWaiting = false;
          if (pending.offset < pending.chunk.length) return this._codecPump();
          this._codecPending = null; pending.callback(); return;
        }
        if (this.push(Buffer.from(data))) this._codecPump();
      });
    }
    _destroy(error, callback) {
      setImmediate(() => {
        try { if (this._codecId !== null) call('zlibClose', this._codecId); }
        catch (failure) { error ??= failure; }
        this._codecId = null;
        const pending = this._codecPending; this._codecPending = null;
        if (pending) pending.callback(error ?? Object.assign(new Error('Compression stream is destroyed'), {code:'ERR_STREAM_DESTROYED'}));
        callback(error);
      });
    }
  }
  const className = name[0].toUpperCase() + name.slice(1);
  zlib[className] = CodecStream;
  zlib['create' + className] = options => new CodecStream(options);
}
`;
