/** Numeric Buffer operations stay in guest memory, including shared byte views. */
export const bufferNumbersSource = String.raw`
const bufferOffset = (buffer, offset, width) => {
  if (typeof offset !== 'number') throw Object.assign(new TypeError('Offset must be a number'), {code:'ERR_INVALID_ARG_TYPE'});
  if (Math.floor(offset) !== offset) throw Object.assign(new RangeError('Offset must be an integer'), {code:'ERR_OUT_OF_RANGE'});
  if (offset < 0 || offset + width > buffer.byteLength) throw Object.assign(new RangeError('Offset is outside the buffer'), {code:buffer.byteLength < width ? 'ERR_BUFFER_OUT_OF_BOUNDS' : 'ERR_OUT_OF_RANGE'});
};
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
