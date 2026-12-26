/** Ordinary file APIs use the invocation's bounded, retained descriptors. */
export const fileOperationsSource = String.raw`
fs.readlink = (path, options, callback) => {
  if (typeof options === 'function') { callback = options; options = undefined; }
  if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
  const enc = fileEncoding(options, true);
  path = filePath(path);
  setImmediate(() => {
    let target;
    try { target = fs.readlinkSync(path, enc); } catch (error) { return callback(error); }
    return callback(null, target);
  });
};
fs.promises.readlink = async (path, options) => fs.readlinkSync(path, options);
const removalOptions = (options = {}) => {
  if (options === null || typeof options !== 'object') throw Object.assign(new TypeError('Expected rm options'), {code:'ERR_INVALID_ARG_TYPE'});
  const {recursive = false, force = false} = options;
  if (typeof recursive !== 'boolean' || typeof force !== 'boolean') throw Object.assign(new TypeError('Expected boolean recursive and force'), {code:'ERR_INVALID_ARG_TYPE'});
  return {recursive,force};
};
const removePath = (path, options) => {
  try {
    if (fs.lstatSync(path).isDirectory()) {
      if (!options.recursive) throw Object.assign(new Error('Path is a directory: ' + path), {code:'ERR_FS_EISDIR',errno:21,syscall:'rm',path});
      for (const name of fs.readdirSync(path)) removePath(path + '/' + name, options);
      fs.rmdirSync(path);
    } else fs.unlinkSync(path);
  } catch (error) {
    if (!options.force || error.code !== 'ENOENT') throw error;
  }
};
fs.rmSync = (path, options) => { removePath(filePath(path), removalOptions(options)); };
fs.rm = (path, options, callback) => {
  if (typeof options === 'function') { callback = options; options = undefined; }
  if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
  path = filePath(path); options = removalOptions(options);
  setImmediate(() => {
    try { removePath(path, options); } catch (error) { return callback(error); }
    return callback(null);
  });
};
fs.promises.rm = async (path, options) => fs.rmSync(path, options);
const fileLength = (length = 0) => {
  if (typeof length !== 'number') throw Object.assign(new TypeError('Expected a numeric file length'), {code:'ERR_INVALID_ARG_TYPE'});
  if (!Number.isSafeInteger(length)) throw Object.assign(new RangeError('Invalid file length'), {code:'ERR_OUT_OF_RANGE'});
  return Math.max(0, length);
};
fs.ftruncateSync = (fd, length) => { descriptor(fd); call('fileTruncate', fd, fileLength(length)); };
fs.truncateSync = (path, length) => {
  length = fileLength(length);
  if (typeof path === 'number') return fs.ftruncateSync(path, length);
  const fd = fs.openSync(path, 'r+');
  try { fs.ftruncateSync(fd, length); } finally { fs.closeSync(fd); }
};
for (const name of ['truncate','ftruncate']) {
  fs[name] = (path, length, callback) => {
    if (typeof length === 'function') { callback = length; length = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    if (name === 'ftruncate' || typeof path === 'number') descriptor(path); else path = filePath(path);
    length = fileLength(length);
    setImmediate(() => {
      try { fs[name + 'Sync'](path, length); } catch (error) { return callback(error); }
      return callback(null);
    });
  };
}
fs.promises.truncate = async (path, length) => fs.truncateSync(filePath(path), length);
const fileTime = value => {
  if (typeof value === 'string' && +value == value && Number.isFinite(+value)) return +value;
  if (Number.isFinite(value)) return value < 0 ? Date.now() / 1000 : value;
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.getTime() / 1000;
  throw Object.assign(new TypeError('Expected a Date or time in seconds'), {code:'ERR_INVALID_ARG_TYPE'});
};
for (const name of ['utimes','futimes']) {
  fs[name + 'Sync'] = (path, atime, mtime) => {
    if (name === 'futimes') descriptor(path); else path = filePath(path);
    call(name, path, fileTime(atime), fileTime(mtime));
  };
  fs[name] = (path, atime, mtime, callback) => {
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    if (name === 'futimes') descriptor(path); else path = filePath(path);
    atime = fileTime(atime); mtime = fileTime(mtime);
    setImmediate(() => {
      try { call(name, path, atime, mtime); } catch (error) { return callback(error); }
      return callback(null);
    });
  };
}
fs.promises.utimes = async (path, atime, mtime) => fs.utimesSync(path, atime, mtime);
fs.appendFileSync = (path, data, options) => fs.writeFileSync(path, data, writeOptions(options, 'a'));
fs.renameSync = (from, to) => { call('rename', filePath(from), filePath(to)); };
fs.linkSync = (from, to) => { call('link', filePath(from), filePath(to)); };
fs.symlinkSync = (target, path) => { call('symlink', filePath(target), filePath(path)); };
fs.copyFileSync = (from, to, mode = 0) => {
  if (!Number.isInteger(mode) || mode < 0 || mode > 7) throw new TypeError('Invalid copy mode');
  call('copyFile', filePath(from), filePath(to), mode);
};
for (const name of ['appendFile','rename','copyFile','link','symlink']) {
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
  async readv(buffers, position) {
    const bytesRead = fs.readvSync(this.#open(), buffers, position);
    return {bytesRead,buffers};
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
  async writev(buffers, position) {
    const bytesWritten = fs.writevSync(this.#open(), buffers, position);
    return {bytesWritten,buffers};
  }
  async readFile(options) { return fs.readFileSync(this.#open(), options); }
  async writeFile(data, options) { fs.writeFileSync(this.#open(), data, options); }
  async appendFile(data, options) { fs.appendFileSync(this.#open(), data, options); }
  async stat(options) { return fs.fstatSync(this.#open(), options); }
  async utimes(atime, mtime) { fs.futimesSync(this.#open(), atime, mtime); }
  async truncate(length) { fs.ftruncateSync(this.#open(), length); }
  async sync() { call('fileFlush', this.#open()); }
  async datasync() { call('fileFlush', this.#open()); }
}
fs.promises.open = async (path, flags, mode) => new FileHandle(fs.openSync(path, flags, mode));
`;
