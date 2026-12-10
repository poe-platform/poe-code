/** Numeric descriptors identify only handles owned by the current invocation. */
export const fileDescriptorsSource = String.raw`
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
Object.assign(fs, {
  openSync(path, flags = 'r', mode) {
    if (!['r','r+','w','wx','w+','wx+','a','ax','a+','ax+'].includes(flags)) throw new TypeError('Unsupported file flags');
    if (mode != null && (!Number.isInteger(mode) || mode < 0 || mode > 0o7777)) throw new TypeError('Invalid file mode');
    return call('fileOpen', path, flags, flags !== 'r', 0, mode);
  },
  closeSync(fd) { descriptor(fd); call('fileClose', fd, false); },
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
    if (!length) return 0;
    bytes = bytes.subarray(offset, offset + length);
    if (fd === 1 || fd === 2) {
      if (position != null) throw Object.assign(new Error('Output is not seekable'), {code:'ESPIPE'});
      for (let offset = 0; offset < bytes.length; offset += 65536) call('output', Array.from(bytes.subarray(offset, offset + 65536)), fd === 2);
      return bytes.length;
    }
    return call('fileWrite', fd, Array.from(bytes), position);
  },
});
`;
