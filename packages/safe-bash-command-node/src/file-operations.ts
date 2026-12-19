/** Ordinary file APIs use the invocation's bounded, retained descriptors. */
export const fileOperationsSource = String.raw`
fs.appendFileSync = (path, data, options) => fs.writeFileSync(path, data, writeOptions(options, 'a'));
fs.renameSync = (from, to) => { call('rename', filePath(from), filePath(to)); };
fs.copyFileSync = (from, to, mode = 0) => {
  if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new TypeError('Invalid copy mode');
  call('copyFile', filePath(from), filePath(to), mode);
};
for (const name of ['appendFile','rename','copyFile']) {
  fs[name] = (...args) => {
    const callback = args.pop();
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    args[0] = name === 'appendFile' && typeof args[0] === 'number' ? args[0] : filePath(args[0]);
    if (name === 'appendFile') args[2] = writeOptions(args[2], 'a');
    else args[1] = filePath(args[1]);
    setImmediate(() => {
      try { fs[name + 'Sync'](...args); } catch (error) { return callback(error); }
      return callback(null);
    });
  };
  fs.promises[name] = async (...args) => fs[name + 'Sync'](...args);
}
class FileHandle {
  #fd;
  constructor(fd) { this.#fd = fd; }
  get fd() { return this.#fd; }
  #open() {
    if (this.#fd === -1) throw Object.assign(new Error('File handle is closed'), {code:'EBADF'});
    return this.#fd;
  }
  async close() { if (this.#fd !== -1) { const fd = this.#fd; this.#fd = -1; fs.closeSync(fd); } }
  async read(buffer, offset, length, position) {
    if (buffer === undefined || !ArrayBuffer.isView(buffer)) {
      const options = buffer ?? {};
      buffer = options.buffer ?? Buffer.alloc(16384);
      offset = options.offset ?? 0; length = options.length ?? buffer.byteLength - offset; position = options.position ?? null;
    } else if (offset && typeof offset === 'object') {
      const options = offset; offset = options.offset ?? 0; length = options.length ?? buffer.byteLength - offset; position = options.position ?? null;
    }
    const bytesRead = fs.readSync(this.#open(), buffer, offset, length, position);
    return {bytesRead,buffer};
  }
  async write(buffer, offset, length, position) {
    if (ArrayBuffer.isView(buffer)) {
      if (typeof offset === 'object') {
        ({offset = 0, length = buffer.byteLength - offset, position = null} = offset ?? {});
      }
      offset ??= 0;
      if (typeof length !== 'number') length = buffer.byteLength - offset;
      if (typeof position !== 'number') position = null;
    }
    const bytesWritten = fs.writeSync(this.#open(), buffer, offset, length, position);
    return {bytesWritten,buffer};
  }
  async readFile(options) { return fs.readFileSync(this.#open(), options); }
  async writeFile(data, options) { fs.writeFileSync(this.#open(), data, options); }
  async appendFile(data, options) { fs.appendFileSync(this.#open(), data, options); }
  async stat(options) { return fs.fstatSync(this.#open(), options); }
  async sync() { call('fileFlush', this.#open()); }
  async datasync() { call('fileFlush', this.#open()); }
}
fs.promises.open = async (path, flags, mode) => new FileHandle(fs.openSync(path, flags, mode));
`;
