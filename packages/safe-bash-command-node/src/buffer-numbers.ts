/** Numeric Buffer operations stay in guest memory, including shared byte views. */
export const bufferNumbersSource = String.raw`
const bufferOffset = (buffer, offset, width) => {
  if (typeof offset !== 'number') throw Object.assign(new TypeError('Offset must be a number'), {code:'ERR_INVALID_ARG_TYPE'});
  if (Math.floor(offset) !== offset) throw Object.assign(new RangeError('Offset must be an integer'), {code:'ERR_OUT_OF_RANGE'});
  if (offset < 0 || offset + width > buffer.byteLength) throw Object.assign(new RangeError('Offset is outside the buffer'), {code:buffer.byteLength < width ? 'ERR_BUFFER_OUT_OF_BOUNDS' : 'ERR_OUT_OF_RANGE'});
};
const bufferWidth = width => {
  if (typeof width !== 'number') throw Object.assign(new TypeError('Byte length must be a number'), {code:'ERR_INVALID_ARG_TYPE'});
  if (!Number.isInteger(width) || width < 1 || width > 6) throw Object.assign(new RangeError('Byte length must be between 1 and 6'), {code:'ERR_OUT_OF_RANGE'});
};
for (const signed of [false,true]) for (const little of [true,false]) {
  const endian = little ? 'LE' : 'BE', name = (signed ? 'Int' : 'UInt') + endian;
  Buffer.prototype['read' + name] = function(offset, width) {
    bufferWidth(width);
    bufferOffset(this, offset, width);
    let value = 0;
    for (let index = 0; index < width; index++) value = value * 256 + this[offset + (little ? width - index - 1 : index)];
    return signed && value >= 2 ** (width * 8 - 1) ? value - 2 ** (width * 8) : value;
  };
  Buffer.prototype['write' + name] = function(value, offset, width) {
    bufferWidth(width);
    value = +value;
    const min = signed ? -(2 ** (width * 8 - 1)) : 0, max = 2 ** (width * 8 - (signed ? 1 : 0)) - 1;
    if (value < min || value > max) throw Object.assign(new RangeError('Value is outside the integer range'), {code:'ERR_OUT_OF_RANGE'});
    bufferOffset(this, offset, width);
    for (let index = 0; index < width; index++) {
      this[offset + (little ? index : width - index - 1)] = index < 4
        ? value >>> (index * 8) : Math.floor(value / 2 ** (index * 8));
    }
    return offset + width;
  };
  if (!signed) {
    Buffer.prototype['readUint' + endian] = Buffer.prototype['read' + name];
    Buffer.prototype['writeUint' + endian] = Buffer.prototype['write' + name];
  }
}
for (const bits of [8,16,32]) for (const signed of [false,true]) for (const little of bits === 8 ? [true] : [true,false]) {
  const width = bits / 8, endian = bits === 8 ? '' : little ? 'LE' : 'BE';
  const name = (signed ? 'Int' : 'UInt') + bits + endian;
  const viewType = (signed ? 'Int' : 'Uint') + bits;
  const min = signed ? -(2 ** (bits - 1)) : 0, max = 2 ** (bits - (signed ? 1 : 0)) - 1;
  Buffer.prototype['read' + name] = function(offset = 0) {
    bufferOffset(this, offset, width);
    return new DataView(this.buffer, this.byteOffset, this.byteLength)['get' + viewType](offset, little);
  };
  Buffer.prototype['write' + name] = function(value, offset = 0) {
    value = +value;
    if (value < min || value > max) throw Object.assign(new RangeError('Value is outside the integer range'), {code:'ERR_OUT_OF_RANGE'});
    bufferOffset(this, offset, width);
    new DataView(this.buffer, this.byteOffset, this.byteLength)['set' + viewType](offset, value, little);
    return offset + width;
  };
  if (!signed) {
    Buffer.prototype['readUint' + bits + endian] = Buffer.prototype['read' + name];
    Buffer.prototype['writeUint' + bits + endian] = Buffer.prototype['write' + name];
  }
}
for (const signed of [false,true]) for (const little of [true,false]) {
  const endian = little ? 'LE' : 'BE', name = (signed ? 'BigInt64' : 'BigUInt64') + endian;
  const viewType = signed ? 'BigInt64' : 'BigUint64';
  const min = signed ? -(2n ** 63n) : 0n, max = 2n ** (signed ? 63n : 64n) - 1n;
  Buffer.prototype['read' + name] = function(offset = 0) {
    bufferOffset(this, offset, 8);
    return new DataView(this.buffer, this.byteOffset, this.byteLength)['get' + viewType](offset, little);
  };
  Buffer.prototype['write' + name] = function(value, offset = 0) {
    if (value < min || value > max) throw Object.assign(new RangeError('Value is outside the integer range'), {code:'ERR_OUT_OF_RANGE'});
    bufferOffset(this, offset, 8);
    // Node checks range and offset before rejecting non-BigInt operands. Unlike
    // DataView's coercion, a BigInt bitwise operation rejects numbers and strings.
    new DataView(this.buffer, this.byteOffset, this.byteLength)['set' + viewType](offset, value & -1n, little);
    return offset + 8;
  };
  if (!signed) {
    Buffer.prototype['readBigUint64' + endian] = Buffer.prototype['read' + name];
    Buffer.prototype['writeBigUint64' + endian] = Buffer.prototype['write' + name];
  }
}
for (const [name,bits] of [['Float',32],['Double',64]]) for (const little of [true,false]) {
  const width=bits/8, suffix=name+(little ? 'LE' : 'BE');
  Buffer.prototype['read'+suffix] = function(offset = 0) {
    bufferOffset(this,offset,width);
    return new DataView(this.buffer,this.byteOffset,this.byteLength)['getFloat'+bits](offset,little);
  };
  Buffer.prototype['write'+suffix] = function(value,offset = 0) {
    value=+value;
    bufferOffset(this,offset,width);
    new DataView(this.buffer,this.byteOffset,this.byteLength)['setFloat'+bits](offset,value,little);
    return offset+width;
  };
}
`;
