/** Numeric descriptors identify only handles owned by the current invocation. */
export const fileDescriptorsSource = String.raw`
const fsConstants = Object.freeze({
  COPYFILE_EXCL:1,COPYFILE_FICLONE:2,COPYFILE_FICLONE_FORCE:4,
  F_OK:0,R_OK:4,W_OK:2,X_OK:1,
  O_RDONLY:0,O_WRONLY:1,O_RDWR:2,O_CREAT:64,O_EXCL:128,O_TRUNC:512,O_APPEND:1024,
  S_IFMT:0o170000,S_IFREG:0o100000,S_IFDIR:0o040000,S_IFCHR:0o020000,
  S_IFBLK:0o060000,S_IFIFO:0o010000,S_IFLNK:0o120000,S_IFSOCK:0o140000,
  S_IRWXU:0o700,S_IRUSR:0o400,S_IWUSR:0o200,S_IXUSR:0o100,
  S_IRWXG:0o070,S_IRGRP:0o040,S_IWGRP:0o020,S_IXGRP:0o010,
  S_IRWXO:0o007,S_IROTH:0o004,S_IWOTH:0o002,S_IXOTH:0o001,
});
fs.constants = fsConstants; builtins.constants = fsConstants;
const fileOpenFlags = {r:fsConstants.O_RDONLY,'r+':fsConstants.O_RDWR};
for (const [flag, options] of [
  ['w',fsConstants.O_CREAT|fsConstants.O_TRUNC],['wx',fsConstants.O_CREAT|fsConstants.O_TRUNC|fsConstants.O_EXCL],
  ['a',fsConstants.O_CREAT|fsConstants.O_APPEND],['ax',fsConstants.O_CREAT|fsConstants.O_APPEND|fsConstants.O_EXCL],
]) {
  fileOpenFlags[flag] = fsConstants.O_WRONLY|options;
  fileOpenFlags[flag+'+'] = fsConstants.O_RDWR|options;
}
const fileFlags = value => {
  if (typeof value === 'number') {
    for (const [flag, bits] of Object.entries(fileOpenFlags)) {
      if (value === bits || (bits & fsConstants.O_EXCL) && value === (bits & ~fsConstants.O_TRUNC)) return flag;
    }
  } else if (typeof value === 'string' && Object.hasOwn(fileOpenFlags, value)) return value;
  throw new TypeError('Unsupported file flags');
};
const descriptor = fd => {
  if (!Number.isSafeInteger(fd) || fd < 0) throw new TypeError('Expected a nonnegative file descriptor');
};
const descriptorPosition = position => {
  if (position != null && (!Number.isSafeInteger(position) || position < 0)) throw new RangeError('Invalid file position');
};
const descriptorBytes = value => {
  if (!ArrayBuffer.isView(value)) throw new TypeError('Expected an ArrayBuffer view');
  return new Uint8Array(value.buffer, value.byteOffset, value.byteLength);
};
const descriptorBuffers = buffers => {
  if (!Array.isArray(buffers)) throw new TypeError('Expected an array of buffers');
  for (const buffer of buffers) descriptorBytes(buffer);
};
Object.assign(fs, {
  open(path, flags, mode, callback) {
    if (arguments.length < 3) { callback = flags; flags = 'r'; mode = undefined; }
    else if (typeof mode === 'function') { callback = mode; mode = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    path = filePath(path);
    flags = fileFlags(flags === undefined ? 'r' : flags);
    if (mode != null && (!Number.isInteger(mode) || mode < 0 || mode > 0o7777)) throw new TypeError('Invalid file mode');
    setImmediate(() => {
      let fd;
      try { fd = fs.openSync(path, flags, mode); } catch (error) { return callback(error); }
      return callback(null, fd);
    });
  },
  openSync(path, flags = 'r', mode) {
    flags = fileFlags(flags);
    if (mode != null && (!Number.isInteger(mode) || mode < 0 || mode > 0o7777)) throw new TypeError('Invalid file mode');
    return call('fileOpen', filePath(path), flags, flags !== 'r', 0, mode);
  },
  closeSync(fd) { descriptor(fd); call('fileClose', fd, false); },
  close(fd, callback = error => { if (error) throw error; }) {
    descriptor(fd);
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    setImmediate(() => {
      try { fs.closeSync(fd); } catch (error) { return callback(error); }
      return callback(null);
    });
  },
  read(fd, buffer, offset, length, position, callback) {
    descriptor(fd); descriptorPosition(position);
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    const bytes = descriptorBytes(buffer);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length ||
        !Number.isSafeInteger(length) || length < 0 || length > bytes.length - offset) throw new RangeError('Invalid buffer range');
    setImmediate(() => {
      let count;
      try { count = fs.readSync(fd, buffer, offset, length, position); }
      catch (error) { return callback(error, 0, buffer); }
      return callback(null, count, buffer);
    });
  },
  readSync(fd, buffer, offset = 0, length, position = null) {
    descriptor(fd); descriptorPosition(position);
    const bytes = descriptorBytes(buffer);
    length ??= bytes.length - offset;
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length ||
        !Number.isSafeInteger(length) || length < 0 || length > bytes.length - offset) throw new RangeError('Invalid buffer range');
    if (!length) return 0;
    if (fd === 0 && position !== null) throw Object.assign(new Error('Input is not seekable'), {code:'ESPIPE'});
    const result = fd === 0 ? call('input', Math.min(length, 65536)) : call('fileRead', fd, length, position);
    bytes.set(result, offset); return result.length;
  },
  readv(fd, buffers, position, callback) {
    if (typeof position === 'function') { callback = position; position = null; }
    descriptor(fd); descriptorPosition(position); descriptorBuffers(buffers);
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    setImmediate(() => {
      let count;
      try { count = fs.readvSync(fd, buffers, position); }
      catch (error) { return callback(error, 0, buffers); }
      return callback(null, count, buffers);
    });
  },
  readvSync(fd, buffers, position = null) {
    descriptor(fd); descriptorPosition(position); descriptorBuffers(buffers);
    let read = 0;
    for (const buffer of buffers) {
      const length = buffer.byteLength;
      const count = fs.readSync(fd, buffer, 0, length, position == null ? null : position + read);
      read += count;
      if (count < length) break;
    }
    return read;
  },
  writev(fd, buffers, position, callback) {
    if (typeof position === 'function') { callback = position; position = null; }
    descriptor(fd); descriptorPosition(position); descriptorBuffers(buffers);
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    setImmediate(() => {
      let count;
      try { count = fs.writevSync(fd, buffers, position); }
      catch (error) { return callback(error, 0, buffers); }
      return callback(null, count, buffers);
    });
  },
  writevSync(fd, buffers, position = null) {
    descriptor(fd); descriptorPosition(position); descriptorBuffers(buffers);
    let written = 0;
    for (const buffer of buffers) {
      const length = buffer.byteLength;
      const count = fs.writeSync(fd, buffer, 0, length, position == null ? null : position + written);
      written += count;
      if (count < length) break;
    }
    return written;
  },
  writeSync(fd, value, offset, length, position) {
    descriptor(fd);
    let bytes;
    if (typeof value === 'string') {
      const enc = typeof offset === 'string' && length === undefined ? offset : length;
      position = typeof offset === 'string' && length === undefined ? null : offset;
      bytes = Buffer.from(value, encoding(enc)); offset = 0; length = bytes.length;
    } else {
      bytes = descriptorBytes(value); offset ??= 0; length ??= bytes.length - offset;
    }
    descriptorPosition(position);
    if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.length ||
        !Number.isSafeInteger(length) || length < 0 || length > bytes.length - offset) throw new RangeError('Invalid buffer range');
    bytes = bytes.subarray(offset, offset + length);
    if (fd === 1 || fd === 2) {
      if (position != null) throw Object.assign(new Error('Output is not seekable'), {code:'ESPIPE'});
      for (let offset = 0; offset < bytes.length; offset += 65536) call('output', Array.from(bytes.subarray(offset, offset + 65536)), fd === 2);
      return bytes.length;
    }
    return call('fileWrite', fd, bytes, position);
  },
});
`;
