/** V8 wire format 15, evaluated inside QuickJS so allocations and work stay budgeted. */
export const v8Source = String.raw`
const v8 = (() => {
  const viewTypes = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
    Int32Array, Uint32Array, Float32Array, Float64Array, DataView, Buffer, BigInt64Array, BigUint64Array];
  const errorTypes = {E:EvalError, R:RangeError, F:ReferenceError, S:SyntaxError, T:TypeError, U:URIError};
  const regexpFlags = ['g', 'i', 'm', 'y', 'u', 's', 'l', 'd', 'v'];
  const invalid = () => { throw new Error('Unable to deserialize cloned data'); };
  const unclonable = () => { throw new Error('Value could not be cloned'); };
  function serialize(value) {
    let bytes = new Uint8Array(256), position = 0;
    const objects = new Map();
    const reserve = count => {
      if (position + count > 0xffffffff) throw new RangeError('Serialized value is too large');
      if (position + count <= bytes.length) return;
      const next = new Uint8Array(Math.max(position + count, bytes.length * 2));
      next.set(bytes); bytes = next;
    };
    const byte = value => { reserve(1); bytes[position++] = value; };
    const tag = value => byte(value.charCodeAt(0));
    const uint = value => {
      do { byte((value & 127) | (value > 127 ? 128 : 0)); value >>>= 7; } while (value);
    };
    const raw = value => { reserve(value.length); bytes.set(value, position); position += value.length; };
    const double = value => { reserve(8); new DataView(bytes.buffer).setFloat64(position, value, true); position += 8; };
    const bigint = value => {
      const negative = value < 0n;
      if (negative) value = -value;
      const digits = value === 0n ? 0 : Math.ceil(value.toString(16).length / 16) * 8;
      uint(digits * 2 + Number(negative));
      for (let i = 0; i < digits; i++) { byte(Number(value & 255n)); value >>= 8n; }
    };
    const string = value => {
      const length = value.length * 2;
      if (length > 0xffffffff) throw new RangeError('Serialized string is too large');
      let header = 2;
      for (let size = length; size > 127; size >>>= 7) header++;
      // V8 requires two-byte strings to begin at an even stream offset.
      if ((position + header) % 2) byte(0);
      tag('c'); uint(length); reserve(length);
      for (let i = 0; i < value.length; i++) {
        const code = value.charCodeAt(i); bytes[position++] = code & 255; bytes[position++] = code >>> 8;
      }
    };
    const properties = (value, end, length) => {
      let count = 0;
      for (const key of Object.keys(value)) {
        if (!Object.hasOwn(value, key)) continue;
        write(key); write(value[key]); count++;
      }
      tag(end); uint(count);
      if (length !== undefined) uint(length);
    };
    const write = value => {
      if (value === undefined) return tag('_');
      if (value === null) return tag('0');
      switch (typeof value) {
        case 'boolean': return tag(value ? 'T' : 'F');
        case 'number': tag('N'); return double(value);
        case 'bigint': tag('Z'); return bigint(value);
        case 'string': return string(value);
        case 'symbol': case 'function': return unclonable();
      }
      if (objects.has(value)) { tag('^'); uint(objects.get(value)); return; }
      objects.set(value, objects.size);
      if (Array.isArray(value)) {
        const length = value.length; tag('a'); uint(length); properties(value, '@', length);
      } else if (value instanceof Map) {
        const entries = Array.from(value); tag(';');
        for (const [key, item] of entries) { write(key); write(item); }
        tag(':'); uint(entries.length * 2);
      } else if (value instanceof Set) {
        const entries = Array.from(value); tag("'");
        for (const item of entries) write(item);
        tag(','); uint(entries.length);
      } else if (value instanceof Date) { tag('D'); double(value.getTime());
      } else if (value instanceof RegExp) {
        tag('R'); string(value.source);
        uint(regexpFlags.reduce((flags, flag, index) => flags | (value.flags.includes(flag) ? 1 << index : 0), 0));
      } else if (value instanceof ArrayBuffer) {
        if (value.resizable) return unclonable();
        tag('B'); uint(value.byteLength); raw(new Uint8Array(value));
      } else if (ArrayBuffer.isView(value)) {
        const index = Buffer.isBuffer(value) ? 10 : viewTypes.findIndex(Type => value instanceof Type);
        if (index < 0) return unclonable();
        tag('\\'); uint(index); uint(value.byteLength);
        raw(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      } else if (value instanceof Boolean) { tag(value.valueOf() ? 'y' : 'x');
      } else if (value instanceof Number) { tag('n'); double(value.valueOf());
      } else if (value instanceof String) { tag('s'); string(value.valueOf());
      } else if (Object.prototype.toString.call(value) === '[object BigInt]') { tag('z'); bigint(BigInt.prototype.valueOf.call(value));
      } else if (value instanceof Error) {
        tag('r');
        for (const [key, Type] of Object.entries(errorTypes)) if (value.name === Type.name) { tag(key); break; }
        if (Object.hasOwn(value, 'message')) { tag('m'); string(String(value.message)); }
        if (typeof value.stack === 'string') { tag('s'); string(value.stack); }
        if (Object.hasOwn(value, 'cause')) { tag('c'); write(value.cause); }
        tag('.');
      } else if (Object.prototype.toString.call(value) === '[object Object]') {
        tag('o'); properties(value, '{');
      } else unclonable();
    };
    byte(255); uint(15); write(value);
    return Buffer.from(bytes.subarray(0, position));
  }
  function deserialize(input) {
    if (!(input instanceof ArrayBuffer) && !ArrayBuffer.isView(input))
      throw Object.assign(new TypeError('Expected a buffer'), {code:'ERR_INVALID_ARG_TYPE'});
    const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
    const objects = [];
    let position = 0;
    const raw = length => {
      if (length > bytes.length - position) invalid();
      const result = bytes.subarray(position, position + length); position += length; return result;
    };
    const byte = () => { if (position >= bytes.length) invalid(); return bytes[position++]; };
    const uint = () => {
      let value = 0;
      for (let shift = 0; shift <= 28; shift += 7) {
        const part = byte();
        if (shift === 28 && part > 15) invalid();
        value += (part & 127) * 2 ** shift;
        if (!(part & 128)) return value;
      }
      return invalid();
    };
    const peek = () => {
      while (position < bytes.length && bytes[position] === 0) position++;
      if (position >= bytes.length) invalid();
      return String.fromCharCode(bytes[position]);
    };
    const tag = () => { const value = peek(); position++; return value; };
    const double = () => { const data = raw(8); return new DataView(data.buffer, data.byteOffset, 8).getFloat64(0, true); };
    const bigint = () => {
      const bits = uint(), data = raw(bits >>> 1);
      let value = 0n;
      for (let i = data.length - 1; i >= 0; i--) value = (value << 8n) | BigInt(data[i]);
      return bits & 1 ? -value : value;
    };
    const string = kind => {
      const data = raw(uint());
      if (kind === 'S') return new TextDecoder().decode(data);
      if (kind === 'c' && data.length % 2) invalid();
      let value = '';
      for (let i = 0; i < data.length; i += kind === 'c' ? 2 : 1)
        value += String.fromCharCode(kind === 'c' ? data[i] | data[i + 1] << 8 : data[i]);
      return value;
    };
    const remember = value => { objects.push(value); return value; };
    const property = (value, key, item) => {
      if (typeof key !== 'string' && typeof key !== 'number') invalid();
      if (Object.hasOwn(value, key)) invalid();
      Object.defineProperty(value, key, {value:item, writable:true, configurable:true, enumerable:true});
    };
    const properties = (value, end) => {
      let count = 0;
      while (peek() !== end) { const key = read(); property(value, key, read()); count++; }
      tag(); if (uint() !== count) invalid();
    };
    const read = () => {
      const kind = tag();
      switch (kind) {
        case '?': uint(); return read();
        case '_': return undefined;
        case '0': return null;
        case 'T': return true;
        case 'F': return false;
        case 'I': { const value = uint(); return (value >>> 1) ^ -(value & 1); }
        case 'U': return uint();
        case 'N': return double();
        case 'Z': return bigint();
        case 'S': case '"': case 'c': return string(kind);
        case '^': { const id = uint(); if (id >= objects.length) invalid(); return objects[id]; }
        case 'o': { const value = remember({}); properties(value, '{'); return value; }
        case 'a': case 'A': {
          const length = uint();
          if (kind === 'A' && length > bytes.length - position) invalid();
          const value = remember(new Array(length));
          if (kind === 'A') {
            for (let i = 0; i < length; i++) {
              if (peek() === '-') tag(); else property(value, i, read());
            }
          }
          properties(value, kind === 'a' ? '@' : '$');
          if (uint() !== length || value.length !== length) invalid();
          return value;
        }
        case ';': {
          const value = remember(new Map()); let count = 0;
          while (peek() !== ':') { const key = read(); value.set(key, read()); count += 2; }
          tag(); if (uint() !== count) invalid(); return value;
        }
        case "'": {
          const value = remember(new Set()); let count = 0;
          while (peek() !== ',') { value.add(read()); count++; }
          tag(); if (uint() !== count) invalid(); return value;
        }
        case 'D': return remember(new Date(double()));
        case 'y': case 'x': return remember(new Boolean(kind === 'y'));
        case 'n': return remember(new Number(double()));
        case 'z': return remember(Object(bigint()));
        case 's': { const value = read(); if (typeof value !== 'string') invalid(); return remember(new String(value)); }
        case 'R': {
          const source = read(), flags = uint();
          if (typeof source !== 'string' || flags & ~511 || flags & 64) invalid();
          return remember(new RegExp(source, regexpFlags.filter((_, index) => flags & 1 << index).join('')));
        }
        case 'B': return remember(new Uint8Array(raw(uint())).buffer);
        case '\\': {
          const Type = viewTypes[uint()], data = raw(uint());
          if (!Type || data.length % (Type.BYTES_PER_ELEMENT || 1)) invalid();
          const copy = new Uint8Array(data);
          return remember(new Type(copy.buffer));
        }
        case 'r': {
          let Type = Error;
          if (Object.hasOwn(errorTypes, peek())) Type = errorTypes[tag()];
          const value = remember(new Type()); delete value.stack;
          while (peek() !== '.') {
            const field = tag();
            if (!['m', 's', 'c'].includes(field)) invalid();
            const item = read();
            if (field !== 'c' && typeof item !== 'string') invalid();
            Object.defineProperty(value, {m:'message', s:'stack', c:'cause'}[field], {value:item, writable:true, configurable:true});
          }
          tag(); return value;
        }
        default: return invalid();
      }
    };
    if (byte() !== 255 || uint() !== 15) throw new Error('Unable to deserialize cloned data due to invalid or unsupported version');
    return read();
  }
  return {serialize, deserialize};
})();
`;
