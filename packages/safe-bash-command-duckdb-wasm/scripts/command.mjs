import { DuckDBBindingsBase, ResultStreamIterator, VoidLogger, callSRet, dropResponseBuffers, readString } from 'duckdb-bindings';
import { DataType, RecordBatchReader, TimeUnit } from 'apache-arrow';
import { instance as arrowGet } from 'apache-arrow/visitor/get';
import extensionSources from 'duckdb-extensions';
import DuckDBModule from 'duckdb-module';

const help = `Usage: duckdb [OPTIONS] [DATABASE] [SQL]
Run SQL with the official DuckDB WebAssembly engine over SafeFS.
  -c, -cmd SQL     execute SQL (repeatable)
  -csv | -json     result format (default: pipe-separated rows)
  -header         include column names in delimited output
  -noheader       omit column names
  -separator SEP  delimiter for rows
  -readonly       open the database read-only
  --version       embedded DuckDB version
  --help          this help
With no SQL argument, read SQL from stdin. DATABASE defaults to :memory:.
Interactive dot commands, extension loading and networking are unavailable.
`;

export async function createMedia(options) {
  let db, arrowMetadata, arrowDictionaries;
  const handles = new Map();
  const empty = new Uint8Array();
  const fail = (mod, error) => {
    mod.ccall('duckdb_web_fail_with', null, ['string'], [error?.message ?? String(error)]);
    return 0;
  };
  const checked = fn => (mod, ...args) => {
    try { return fn(mod, ...args); } catch (error) { return fail(mod, error); }
  };
  const text = (mod, pointer, length) => new TextDecoder().decode(mod.HEAPU8.subarray(pointer, pointer + length));
  const info = (mod, fileId) => {
    const [status, pointer, length] = callSRet(mod, 'duckdb_web_fs_get_file_info_by_id', ['number', 'number'], [fileId, 0]);
    if (status !== 0) throw new Error(readString(mod, pointer, length));
    const value = JSON.parse(readString(mod, pointer, length));
    dropResponseBuffers(mod);
    if (value.dataProtocol !== 1) throw new Error('DuckDB network access is disabled');
    return value;
  };
  const runtime = {
    _udfFunctions: new Map(),
    testPlatformFeature(mod, feature) {
      // Instrumented native loops call this sentinel. A zero-byte shell write
      // checks cancellation and caller budgets without changing output.
      if (feature === -1) { if (db?.mod) mod.FS.write(mod.FS.getStream(1), empty, 0, 0); return 0; }
      if (feature < -1) {
        if (~feature & 1) {
          // Upstream serializes record batches without their enum dictionaries.
          // Copy only the UTF-8 labels from the Arrow C array before import
          // releases it. Rows continue through the bounded IPC batch stream.
          const memory = new DataView(mod.HEAPU8.buffer), dictionaries = [];
          const collect = pointer => {
            const dictionary = memory.getUint32(pointer + 48, true);
            if (dictionary) {
              const count = memory.getUint32(dictionary, true), offset = memory.getUint32(dictionary + 16, true);
              const buffers = memory.getUint32(dictionary + 40, true);
              const offsets = memory.getUint32(buffers + 4, true), values = memory.getUint32(buffers + 8, true);
              dictionaries.push(Array.from({ length: count }, (_, index) => {
                const start = memory.getUint32(offsets + (offset + index) * 4, true);
                const end = memory.getUint32(offsets + (offset + index + 1) * 4, true);
                return text(mod, values + start, end - start);
              }));
            }
            const count = memory.getUint32(pointer + 32, true), children = memory.getUint32(pointer + 44, true);
            for (let index = 0; index < count; index++) collect(memory.getUint32(children + index * 4, true));
          };
          collect(~feature & ~1);
          arrowDictionaries = dictionaries;
          return 0;
        }
        // Read the standard Arrow C schema ABI before upstream ImportSchema
        // discards map entry metadata. Only schema metadata is retained, never rows.
        const memory = new DataView(mod.HEAPU8.buffer);
        const schema = pointer => {
          const metadata = new Map();
          let position = memory.getUint32(pointer + 8, true);
          if (position) {
            const count = memory.getInt32(position, true);
            position += 4;
            const read = () => {
              const length = memory.getInt32(position, true);
              position += 4;
              const value = text(mod, position, length);
              position += length;
              return value;
            };
            for (let index = 0; index < count; index++) metadata.set(read(), read());
          }
          const count = memory.getUint32(pointer + 24, true), children = memory.getUint32(pointer + 32, true);
          return { metadata, children: Array.from({ length: count }, (_, index) => schema(memory.getUint32(children + index * 4, true))) };
        };
        arrowMetadata = schema(~feature);
        return 0;
      }
      return feature === 1;
    },
    getDefaultDataProtocol() { return 1; },
    openFile: checked((mod, id, flags) => {
      const file = info(mod, id), FS = mod.FS, path = file.dataUrl || file.fileName;
      let exists = true;
      try { FS.stat(path); } catch (error) { if (error.errno !== 44) throw error; exists = false; }
      if ((!exists && (flags & 128)) || (exists && (flags & 1024))) return 0;
      let mode = (flags & 2) ? ((flags & 1) ? 2 : 1) : 0;
      if (flags & 8) mode |= 64;
      if (flags & 16) mode |= 64 | 512;
      if (flags & 512) mode |= 64 | 128;
      if (flags & 32) mode |= 1024;
      const stream = FS.open(path, mode, 0o600);
      handles.set(id, stream);
      // Upstream OpenedFile is { double size, pointer, modificationTime }.
      const stat = FS.fstat(stream.fd), result = mod._malloc(3 * 8);
      mod.HEAPF64[result / 8] = stat.size;
      mod.HEAPF64[result / 8 + 1] = 0;
      mod.HEAPF64[result / 8 + 2] = stat.mtime.getTime() / 1000;
      return result;
    }),
    syncFile: checked((mod, id) => { const stream = handles.get(id); if (stream?.stream_ops.fsync) stream.stream_ops.fsync(stream); }),
    closeFile: checked((mod, id) => { const stream = handles.get(id); handles.delete(id); if (stream) mod.FS.close(stream); }),
    dropFile() {},
    getLastFileModificationTime: checked((mod, id) => mod.FS.fstat(handles.get(id).fd).mtime.getTime() / 1000),
    truncateFile: checked((mod, id, size) => {
      const stream = handles.get(id);
      stream.stream_ops.setattr(stream, { size });
    }),
    readFile: checked((mod, id, pointer, length, position) => {
      let received = 0;
      while (received < length) {
        const count = mod.FS.read(handles.get(id), mod.HEAPU8, pointer + received, Math.min(length - received, 65536), position + received);
        if (!count) break;
        received += count;
      }
      return received;
    }),
    writeFile: checked((mod, id, pointer, length, position) => {
      const stream = handles.get(id);
      let written = 0;
      while (written < length) {
        const count = mod.FS.write(stream, mod.HEAPU8, pointer + written, Math.min(length - written, 65536), stream.flags & 1024 ? undefined : position + written);
        if (count <= 0) throw new Error('DuckDB file write made no progress');
        written += count;
      }
      return written;
    }),
    checkDirectory: checked((mod, p, n) => { try { return mod.FS.isDir(mod.FS.stat(text(mod, p, n)).mode); } catch (error) { if (error.errno === 44) return false; throw error; } }),
    checkFile: checked((mod, p, n) => { try { return mod.FS.isFile(mod.FS.stat(text(mod, p, n)).mode); } catch (error) { if (error.errno === 44) return false; throw error; } }),
    createDirectory: checked((mod, p, n) => mod.FS.mkdir(text(mod, p, n))),
    removeDirectory: checked((mod, p, n) => mod.FS.rmdir(text(mod, p, n))),
    removeFile: checked((mod, p, n) => mod.FS.unlink(text(mod, p, n))),
    moveFile: checked((mod, from, fn, to, tn) => { mod.FS.rename(text(mod, from, fn), text(mod, to, tn)); return true; }),
    listDirectoryEntries: checked(() => { throw new Error('DuckDB directory listing is unavailable'); }),
    glob: checked((mod, p, n) => {
      const path = text(mod, p, n);
      if (path.includes('://')) throw new Error('DuckDB network access is disabled');
      if (['*', '?', '['].some(char => path.includes(char))) throw new Error('DuckDB file globs are unavailable; provide explicit paths');
      try { if (mod.FS.isFile(mod.FS.stat(path).mode)) mod.ccall('duckdb_web_fs_glob_add_path', null, ['string'], [path]); }
      catch (error) { if (error.errno !== 44) throw error; }
    }),
    progressUpdate() {},
    callScalarUDF() { throw new Error('JavaScript UDFs are unavailable'); },
  };
  class Bindings extends DuckDBBindingsBase {
    instantiateImpl(overrides) {
      globalThis.DUCKDB_RUNTIME = runtime;
      return DuckDBModule({ ...overrides, ...options, noInitialRun: true });
    }
  }
  db = new Bindings(new VoidLogger(), runtime);
  await db.instantiate();
  const mod = db.mod;
  const extensions = new Map(Object.entries(extensionSources).map(([name, base64]) => [name, Uint8Array.from(atob(base64), char => char.charCodeAt(0))]));
  for (const [name, bytes] of extensions) mod.FS.writeFile('/' + name, bytes);
  mod.duckdbCheckpoint = () => runtime.testPlatformFeature(mod, -1);
  mod.duckdbExtensionBytes = path => {
    const name = path.split('/').at(-1);
    const bytes = extensions.get(name) ?? extensions.get(name + '.duckdb_extension.wasm');
    if (!bytes) throw new Error('Only packaged DuckDB extensions can be loaded');
    return bytes;
  };
  // This upstream Emscripten build omits the public fstat helper. Preserve
  // descriptor-based metadata, including retained SafeFS handles after unlink.
  mod.FS.fstat = fd => {
    const stream = mod.FS.getStreamChecked(fd);
    return stream.stream_ops.getattr ? stream.stream_ops.getattr(stream) : stream.node.node_ops.getattr(stream.node);
  };
  const emit = (value, fd = 1) => {
    const bytes = new TextEncoder().encode(value);
    for (let offset = 0; offset < bytes.length;) {
      const count = mod.FS.write(mod.FS.getStream(fd), bytes, offset, Math.min(65536, bytes.length - offset));
      if (count <= 0) throw new Error('DuckDB output made no progress');
      offset += count;
    }
  };
  mod.callMain = args => {
    let connection;
    try {
      let path = ':memory:', mode = 'list', separator = '|', header = false, readonly = false, positional = 0;
      const sql = [];
      for (let index = 0; index < args.length; index++) {
        const arg = args[index];
        if (arg === '--help' || arg === '-help' || arg === '-h') { emit(help); return 0; }
        if (arg === '--version' || arg === '-version') { emit(db.getVersion() + '\n'); return 0; }
        if (arg === '-csv') { mode = 'csv'; separator = ','; }
        else if (arg === '-json') mode = 'json';
        else if (arg === '-list') { mode = 'list'; separator = '|'; }
        else if (arg === '-header') header = true;
        else if (arg === '-noheader') header = false;
        else if (arg === '-readonly') readonly = true;
        else if (arg === '-c' || arg === '-cmd' || arg === '-separator') {
          if (++index >= args.length) throw new Error(`Missing value for ${arg}`);
          if (arg === '-separator') separator = args[index]; else sql.push(args[index]);
        } else if (arg.startsWith('-')) throw new Error(`Unsupported DuckDB option: ${arg}`);
        else if (positional++ === 0) path = arg;
        else if (positional === 2) sql.push(arg);
        else throw new Error('Too many DuckDB arguments');
      }
      if (sql.length === 0) {
        const chunks = [], bytes = new Uint8Array(65536);
        for (;;) { const count = mod.FS.read(mod.FS.getStream(0), bytes, 0, bytes.length); if (!count) break; chunks.push(bytes.slice(0, count)); }
        const input = new Uint8Array(chunks.reduce((sum, bytes) => sum + bytes.length, 0));
        let offset = 0; for (const bytes of chunks) { input.set(bytes, offset); offset += bytes.length; }
        sql.push(new TextDecoder().decode(input));
      }
      // WAL replay first opens read-only. Upstream's page buffer reopens the
      // handle for appending without updating its access flags. Bypass that
      // buffer for the WAL, as useDirectIO already does for the database.
      if (path !== ':memory:') db.registerFileURL(path + '.wal', path + '.wal', 1, true);
      // Ordinary Arrow TIME64 conversion discards TIMETZ offsets. Preserve the
      // upstream logical types in extension metadata and decode each batch.
      db.open({ path, accessMode: readonly ? 2 : 3, maximumThreads: 1, useDirectIO: true, allowUnsignedExtensions: true, arrowLosslessConversion: true });
      connection = db.connect();
      // Instrumented extension bytes differ from the signed upstream payload. The
      // dynamic linker accepts only the build-time hash-verified modules.
      connection.query("SET autoinstall_known_extensions=false; SET autoload_known_extensions=false;");
      for (const name of extensions.keys()) connection.query(`LOAD '/.media-runtime/${name}';`);
      const string = value => value === null || value === undefined ? '' : typeof value === 'object' ? JSON.stringify(value, (_key, item) => typeof item === 'bigint' ? item.toString() : item) : String(value);
      const field = value => {
        const text = string(value);
        return mode === 'csv' && [separator, '"', '\n', '\r'].some(char => text.includes(char)) ? '"' + text.split('"').join('""') + '"' : text;
      };
      const timezoneFormats = new Map();
      const arrowTypes = new WeakMap();
      const quoteKey = text => "'" + text.replace(/[\\']/g, '\\$&') + "'";
      const mapKey = (data, row, field, nested = false) => {
        if (!data.getValid(row)) return 'NULL';
        const { type } = data;
        // Format compound keys before decoding them into JS objects: coercion
        // loses struct/list boundaries and object properties reorder map entries.
        if (DataType.isStruct(type)) return '{' + type.children.map((child, index) =>
          quoteKey(child.name) + ': ' + mapKey(data.children[index], row, child, true)).join(', ') + '}';
        if (DataType.isMap(type)) {
          const entries = data.children[0], parts = [];
          for (let index = data.valueOffsets[row]; index < data.valueOffsets[row + 1]; index++) {
            parts.push(mapKey(entries.children[0], index, entries.type.children[0], true) + '='
              + mapKey(entries.children[1], index, entries.type.children[1], true));
          }
          return '{' + parts.join(', ') + '}';
        }
        if (DataType.isList(type) || DataType.isFixedSizeList(type)) {
          const start = DataType.isList(type) ? data.valueOffsets[row] : row * type.listSize;
          const end = DataType.isList(type) ? data.valueOffsets[row + 1] : start + type.listSize;
          return '[' + Array.from({ length: end - start }, (_entry, index) =>
            mapKey(data.children[0], start + index, type.children[0], true)).join(', ') + ']';
        }
        if (DataType.isUnion(type)) {
          const index = type.typeIdToChildIndex[data.typeIds[row]];
          const child = type.children[index];
          // VARCHAR drops UNION tags, which can make distinct SQL keys equal.
          return '{' + quoteKey(child.name) + ': ' + mapKey(data.children[index], data.valueOffsets?.[row] ?? row, child, true) + '}';
        }
        const text = String(value(data, row, field));
        // DuckDB's nested VARCHAR spelling quotes empty/NULL-like strings,
        // boundary whitespace and structural punctuation; escapes inside quotes.
        return nested && /^$|^null$|^[\t\n\v\f\r ]|[\t\n\v\f\r ]$|["'(),:=[\]{}]/i.test(text) ? quoteKey(text) : text;
      };
      const value = (data, row, field) => {
        if (!data.getValid(row)) return null;
        const { type } = data;
        if (DataType.isDictionary(type)) return arrowDictionaries[type.id][data.values[row]];
        let extension = arrowTypes.get(field);
        if (extension === undefined) {
          extension = field.metadata.get('ARROW:extension:name') ?? '';
          if (extension === 'arrow.opaque') {
            const metadata = JSON.parse(field.metadata.get('ARROW:extension:metadata'));
            extension = metadata.vendor_name + ':' + metadata.type_name;
          }
          arrowTypes.set(field, extension);
        }
        if (DataType.isTime(type) || extension === 'DuckDB:time_tz') {
          let ticks, digits, zone = '';
          if (extension === 'DuckDB:time_tz') {
            const bytes = arrowGet.visit(data, row);
            const bits = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getBigUint64(0, true);
            // DuckDB dtime_tz_t stores microseconds in the high 40 bits and
            // a reverse-biased offset in seconds in the low 24 bits.
            ticks = bits >> 24n;
            digits = 6;
            const offset = 57599 - Number(bits & 0xffffffn), absolute = Math.abs(offset);
            zone = (offset < 0 ? '-' : '+') + String(Math.floor(absolute / 3600)).padStart(2, '0');
            if (absolute % 3600) zone += ':' + String(Math.floor(absolute / 60) % 60).padStart(2, '0');
            if (absolute % 60) zone += ':' + String(absolute % 60).padStart(2, '0');
          } else {
            ticks = data.values[row];
            digits = { [TimeUnit.MICROSECOND]: 6, [TimeUnit.NANOSECOND]: 9 }[type.unit];
          }
          const scale = 10n ** BigInt(digits), seconds = ticks / scale, fraction = ticks % scale;
          let suffix = fraction ? '.' + fraction.toString().padStart(digits, '0') : '';
          while (suffix.endsWith('0')) suffix = suffix.slice(0, -1);
          return [seconds / 3600n, seconds / 60n % 60n, seconds % 60n]
            .map(part => part.toString().padStart(2, '0')).join(':') + suffix + zone;
        }
        if (DataType.isInterval(type)) {
          // DuckDB sends MONTH_DAY_NANO: int32 months, int32 days, int64
          // nanoseconds. Arrow 17 treats it as YEAR_MONTH and uses the wrong
          // stride, so read the complete 16-byte value before formatting it.
          const bytes = new DataView(data.values.buffer, data.values.byteOffset + row * 16, 16);
          const months = bytes.getInt32(0, true), days = bytes.getInt32(4, true);
          const nanos = bytes.getBigInt64(8, true), parts = [];
          for (const [count, unit] of [[Math.trunc(months / 12), 'year'], [months % 12, 'month'], [days, 'day']]) {
            if (count) parts.push(`${count} ${unit}${Math.abs(count) === 1 ? '' : 's'}`);
          }
          if (nanos || parts.length === 0) {
            const absolute = nanos < 0n ? -nanos : nanos, seconds = absolute / 1000000000n;
            let fraction = absolute % 1000000000n ? '.' + (absolute % 1000000000n).toString().padStart(9, '0') : '';
            while (fraction.endsWith('0')) fraction = fraction.slice(0, -1);
            parts.push((nanos < 0n ? '-' : '') + [seconds / 3600n, seconds / 60n % 60n, seconds % 60n]
              .map(part => part.toString().padStart(2, '0')).join(':') + fraction);
          }
          return parts.join(' ');
        }
        if (DataType.isTimestamp(type)) {
          // Arrow's timestamp getter converts to a floating-point millisecond
          // number. Read the signed integer instead, before precision is lost.
          const ticks = data.values[row];
          if (ticks === 9223372036854775807n) return 'infinity';
          if (ticks === -9223372036854775807n) return '-infinity';
          const digits = { [TimeUnit.SECOND]: 0, [TimeUnit.MILLISECOND]: 3, [TimeUnit.MICROSECOND]: 6, [TimeUnit.NANOSECOND]: 9 }[type.unit];
          const scale = 10n ** BigInt(digits);
          let seconds = ticks / scale, fraction = ticks % scale;
          if (fraction < 0n) { seconds--; fraction += scale; }
          let suffix = fraction ? '.' + fraction.toString().padStart(digits, '0') : '';
          while (suffix.endsWith('0')) suffix = suffix.slice(0, -1);
          let date, zone = '', bc = false;
          if (type.timezone && !['UTC', 'Etc/UTC'].includes(type.timezone)) {
            let format = timezoneFormats.get(type.timezone);
            if (!format) {
              format = new Intl.DateTimeFormat('en-US', { timeZone: type.timezone, year: 'numeric', month: '2-digit', day: '2-digit',
                hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', era: 'short', timeZoneName: 'longOffset' });
              timezoneFormats.set(type.timezone, format);
            }
            const parts = Object.fromEntries(format.formatToParts(new Date(Number(seconds) * 1000)).map(part => [part.type, part.value]));
            date = `${parts.year.padStart(4, '0')}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second}`;
            bc = parts.era === 'BC';
            zone = parts.timeZoneName === 'GMT' ? '+00' : parts.timeZoneName.slice(3);
            if (zone.endsWith(':00')) zone = zone.slice(0, -3);
          } else {
            // Gregorian dates repeat every 400 years. Keep Date within one
            // cycle so DuckDB's wide year range and BC dates remain exact.
            const cycleSeconds = 146097n * 86400n;
            let cycles = seconds / cycleSeconds, remainder = seconds % cycleSeconds;
            if (remainder < 0n) { cycles--; remainder += cycleSeconds; }
            const calendar = new Date(Number(remainder) * 1000);
            const year = calendar.getUTCFullYear() + Number(cycles) * 400;
            bc = year <= 0;
            date = String(bc ? 1 - year : year).padStart(4, '0') + calendar.toISOString().slice(4, 19).replace('T', ' ');
            if (type.timezone) zone = '+00';
          }
          return (bc ? date.replace(' ', ' (BC) ') : date) + suffix + zone;
        }
        if (DataType.isUnion(type)) {
          const index = type.typeIdToChildIndex[data.typeIds[row]];
          return value(data.children[index], data.valueOffsets?.[row] ?? row, type.children[index]);
        }
        if (DataType.isStruct(type)) return Object.fromEntries(type.children.map((child, index) => [child.name, value(data.children[index], row, child)]));
        if (DataType.isMap(type)) {
          const entries = data.children[0], result = [];
          for (let index = data.valueOffsets[row]; index < data.valueOffsets[row + 1]; index++) result.push([mapKey(entries.children[0], index, entries.type.children[0]), value(entries.children[1], index, entries.type.children[1])]);
          return Object.fromEntries(result);
        }
        if (DataType.isList(type) || DataType.isFixedSizeList(type)) {
          const start = DataType.isList(type) ? data.valueOffsets[row] : row * type.listSize;
          const end = DataType.isList(type) ? data.valueOffsets[row + 1] : start + type.listSize;
          return Array.from({ length: end - start }, (_entry, index) => value(data.children[0], start + index, type.children[0]));
        }
        const item = arrowGet.visit(data, row);
        // Lossless Arrow also changes these existing scalar representations.
        if (extension === 'arrow.bool8') return item !== 0;
        if (extension === 'arrow.uuid') {
          const hex = Array.from(item, byte => byte.toString(16).padStart(2, '0')).join('');
          return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
        }
        if (extension === 'DuckDB:hugeint' || extension === 'DuckDB:uhugeint') {
          const bytes = new DataView(item.buffer, item.byteOffset, item.byteLength);
          const high = extension === 'DuckDB:hugeint' ? bytes.getBigInt64(8, true) : bytes.getBigUint64(8, true);
          return ((high << 64n) | bytes.getBigUint64(0, true)).toString();
        }
        if (extension === 'DuckDB:bignum') {
          // A three-byte sign/length header precedes the big-endian magnitude.
          // Negative values complement every byte, including the header.
          const negative = (item[0] & 0x80) === 0, mask = negative ? 0xff : 0;
          let hex = '';
          for (let index = 3; index < item.length; index++) hex += (item[index] ^ mask).toString(16).padStart(2, '0');
          return (negative ? '-' : '') + BigInt('0x' + hex).toString();
        }
        if (extension === 'DuckDB:bit') {
          // The first byte counts the padding bits at the start of the payload.
          let text = '';
          for (let index = 1; index < item.length; index++) text += item[index].toString(2).padStart(8, '0').slice(index === 1 ? item[0] : 0);
          return text;
        }
        if (DataType.isBinary(type)) {
          let text = '';
          for (const byte of item) text += byte >= 32 && byte <= 126 && byte !== 34 && byte !== 39 && byte !== 92
            ? String.fromCharCode(byte) : '\\x' + byte.toString(16).toUpperCase().padStart(2, '0');
          return text;
        }
        if (DataType.isDate(type)) {
          // Arrow exposes DATE days as epoch milliseconds, including DuckDB's
          // int32 infinity sentinels. Gregorian day arithmetic retains the full
          // DATE range without JavaScript Date's range limit or year formatting.
          const days = item / 86400000;
          if (days === 2147483647) return 'infinity';
          if (days === -2147483647) return '-infinity';
          // Shift the epoch to March 1 of year 0; each era spans 400 years.
          const shifted = days + 719468, era = Math.floor(shifted / 146097);
          const dayOfEra = shifted - era * 146097;
          const yearOfEra = Math.floor((dayOfEra - Math.floor(dayOfEra / 1460) + Math.floor(dayOfEra / 36524) - Math.floor(dayOfEra / 146096)) / 365);
          const dayOfYear = dayOfEra - (365 * yearOfEra + Math.floor(yearOfEra / 4) - Math.floor(yearOfEra / 100));
          const marchMonth = Math.floor((5 * dayOfYear + 2) / 153);
          const day = dayOfYear - Math.floor((153 * marchMonth + 2) / 5) + 1;
          const month = marchMonth + (marchMonth < 10 ? 3 : -9);
          const year = yearOfEra + era * 400 + (month <= 2 ? 1 : 0);
          return String(year <= 0 ? 1 - year : year).padStart(4, '0') + '-' + String(month).padStart(2, '0') + '-' + String(day).padStart(2, '0') + (year <= 0 ? ' (BC)' : '');
        }
        if (DataType.isDecimal(type)) {
          const integer = item.toString(), negative = integer.startsWith('-');
          const digits = (negative ? integer.slice(1) : integer).padStart(type.scale + 1, '0');
          return (negative ? '-' : '') + (type.scale > 0 ? digits.slice(0, -type.scale) + '.' + digits.slice(-type.scale) : digits);
        }
        if (typeof item === 'bigint') return item.toString();
        return item;
      };
      for (const query of sql) {
        // Use the synchronous upstream pending-query and Arrow batch iterator.
        // connection.query() instead collects the complete result in memory.
        const result = connection.useUnsafe((bindings, id) => {
          let header = bindings.startPendingQuery(id, query, true);
          while (header === null) header = bindings.pollPendingQuery(id);
          const reader = RecordBatchReader.from(new ResultStreamIterator(bindings, id, header)).open();
          const restoreMetadata = (fields, schemas) => {
            if (fields.length !== schemas.length) throw new Error('DuckDB Arrow schema layout changed');
            fields.forEach((field, index) => {
              field.metadata = schemas[index].metadata;
              restoreMetadata(field.type.children ?? [], schemas[index].children);
            });
          };
          restoreMetadata(reader.schema.fields, arrowMetadata.children);
          return reader;
        });
        const fields = result.schema.fields, names = fields.map(field => field.name);
        if (mode === 'json') emit('[');
        else if (header && names.length) emit(names.map(field).join(separator) + '\n');
        let first = true;
        for (const batch of result) {
          for (let row = 0; row < batch.numRows; row++) {
            const values = batch.data.children.map((column, index) => value(column, row, fields[index]));
            if (mode === 'json') {
              emit((first ? '' : ',') + JSON.stringify(Object.fromEntries(names.map((name, index) => [name, values[index]])), (_key, item) => typeof item === 'bigint' ? item.toString() : item));
              first = false;
            } else emit(values.map(field).join(separator) + '\n');
          }
        }
        if (mode === 'json') emit(']\n');
      }
      return 0;
    } catch (error) { emit(`duckdb: ${error?.message ?? String(error)}\n`, 2); return 1; }
    finally { connection?.close(); db.flushFiles(); }
  };
  return mod;
}
