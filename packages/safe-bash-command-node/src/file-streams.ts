/** File handles stay on the host; stream state and data buffers belong to the guest. */
export const fileStreamsSource = String.raw`
const fileStreamOptions = (path, options, writable) => {
  if (typeof path !== 'string' || path.includes('\0')) throw new TypeError('Expected a virtual path');
  if (typeof options === 'string') options = {encoding:options};
  if (options === undefined) options = {};
  if (options === null || typeof options !== 'object') throw new TypeError('Expected file stream options');
  for (const key of Object.keys(options)) if (!['flags','encoding','mode','start','end','highWaterMark','signal','autoClose','emitClose'].includes(key) && !(writable && key === 'defaultEncoding')) throw new TypeError('Unsupported file stream option: ' + key);
  if (options.autoClose !== undefined && options.autoClose !== true) throw new TypeError('File streams require autoClose');
  const flags = fileFlags(options.flags ?? (writable ? 'w' : 'r'));
  if (!(writable ? ['w','wx','a','ax','r+','w+','wx+','a+','ax+'] : ['r','r+']).includes(flags)) throw new TypeError('Unsupported file stream flags');
  const start = options.start ?? 0, end = options.end ?? Infinity, mode = options.mode;
  if (!Number.isSafeInteger(start) || start < 0 || (end !== Infinity && (!Number.isSafeInteger(end) || end < start))) throw new RangeError('Invalid file stream range');
  if (writable && options.end !== undefined) throw new TypeError('Write streams do not accept an end offset');
  if (mode != null && (!Number.isInteger(mode) || mode < 0 || mode > 0o7777)) throw new TypeError('Invalid file mode');
  encoding(options.encoding);
  if (writable) encoding(options.defaultEncoding);
  return {...options,flags,start:options.start,end,mode,highWaterMark:options.highWaterMark ?? 65536};
};
function ReadStream(path, options) {
  if (!(this instanceof ReadStream)) return new ReadStream(path, options);
  options = fileStreamOptions(path, options, false);
  builtins.stream.Readable.call(this, options);
  this.path = path; this.flags = options.flags; this.mode = options.mode;
  this.start = options.start; this.end = options.end; this.pos = this.start;
  this.fd = null; this.bytesRead = 0;
}
Object.setPrototypeOf(ReadStream.prototype, builtins.stream.Readable.prototype);
Object.setPrototypeOf(ReadStream, builtins.stream.Readable);
Object.defineProperty(ReadStream.prototype, 'pending', {configurable:true,get() { return this.fd === null; }});
Object.assign(ReadStream.prototype, {
  _construct(callback) {
    setImmediate(() => {
      if (this.destroyed) return callback();
      try { this.fd = call('fileOpen', this.path, this.flags, false, this.start ?? 0, this.mode); }
      catch (error) { return callback(error); }
      callback(); this.emit('open', this.fd); this.emit('ready');
    });
  },
  _read(size) {
    setImmediate(() => {
      if (this.destroyed) return;
      const count = Math.min(Math.max(1, size), 65536, this.end - (this.pos ?? this.bytesRead) + 1);
      if (count <= 0) return this.push(null);
      let data;
      try { data = Buffer.from(call('fileRead', this.fd, count, this.pos)); }
      catch (error) { this.destroy(error); return; }
      this.bytesRead += data.length; if (this.pos !== undefined) this.pos += data.length;
      if (data.length) this.push(data);
      if (!data.length || (this.pos ?? this.bytesRead) > this.end) this.push(null);
    });
  },
  _destroy(error, callback) {
    setImmediate(() => {
      try { if (this.fd !== null) call('fileClose', this.fd, !!error); }
      catch (failure) { error ??= failure; }
      this.fd = null; callback(error);
    });
  },
  close(callback) { this.destroy(null, callback); }
});
function WriteStream(path, options) {
  if (!(this instanceof WriteStream)) return new WriteStream(path, options);
  options = fileStreamOptions(path, options, true);
  builtins.stream.Writable.call(this, {...options,defaultEncoding:options.encoding ?? options.defaultEncoding ?? 'utf8'});
  this.path = path; this.flags = options.flags; this.mode = options.mode;
  this.start = options.start; this.pos = this.start; this.fd = null; this.bytesWritten = 0;
}
Object.setPrototypeOf(WriteStream.prototype, builtins.stream.Writable.prototype);
Object.setPrototypeOf(WriteStream, builtins.stream.Writable);
Object.defineProperty(WriteStream.prototype, 'pending', {configurable:true,get() { return this.fd === null; }});
Object.assign(WriteStream.prototype, {
  _construct(callback) {
    setImmediate(() => {
      if (this.destroyed) return callback();
      try { this.fd = call('fileOpen', this.path, this.flags, true, this.start ?? 0, this.mode); }
      catch (error) { return callback(error); }
      callback(); this.emit('open', this.fd); this.emit('ready');
    });
  },
  _write(chunk, encoding, callback) {
    let offset = 0;
    const write = () => {
      if (this.destroyed) return callback(new Error('File stream is destroyed'));
      try {
        const count = call('fileWrite', this.fd, Array.from(chunk.subarray(offset, offset + 65536)), this.pos);
        if (this.pos !== undefined) this.pos += count;
        this.bytesWritten += count; offset += count;
      } catch (error) { return callback(error); }
      if (offset < chunk.length) setImmediate(write);
      else callback();
    };
    setImmediate(write);
  },
  _final(callback) {
    setImmediate(() => {
      if (this.destroyed) return callback();
      try { call('fileFlush', this.fd); }
      catch (error) { return callback(error); }
      callback();
    });
  },
  _destroy(error, callback) {
    setImmediate(() => {
      try { if (this.fd !== null) call('fileClose', this.fd, !!error); }
      catch (failure) { error ??= failure; }
      this.fd = null; callback(error);
    });
  },
  close(callback) {
    if (callback !== undefined && typeof callback !== 'function') throw new TypeError('Callback must be a function');
    if (callback) builtins.stream.finished(this, callback);
    this.end();
  }
});
Object.assign(fs, {ReadStream, WriteStream,
  createReadStream: (path, options) => new ReadStream(path, options),
  createWriteStream: (path, options) => new WriteStream(path, options),
});
`;
