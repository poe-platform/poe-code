/** Metadata stays virtual; absent provider fields are not fabricated. */
export const fileStatsSource = String.raw`
class Stats {
  isFile() { return this.type === 'file'; }
  isDirectory() { return this.type === 'directory'; }
  isSymbolicLink() { return this.type === 'symlink'; }
  isCharacterDevice() { return this.type === 'character'; }
  isBlockDevice() { return false; }
  isFIFO() { return this.type === 'fifo'; }
  isSocket() { return this.type === 'socket'; }
}
fs.Stats = Stats;
const statOptions = (options, sync) => {
  options ??= {};
  if (typeof options !== 'object') throw new TypeError('Expected stat options');
  for (const key of Object.keys(options)) if (key !== 'bigint' && !(sync && key === 'throwIfNoEntry')) throw new TypeError('Unsupported stat option: ' + key);
  if (options.bigint !== undefined && options.bigint !== false) throw new TypeError('BigInt stats are unsupported');
  if (options.throwIfNoEntry !== undefined && typeof options.throwIfNoEntry !== 'boolean') throw new TypeError('Expected boolean throwIfNoEntry');
  return options;
};
for (const name of ['stat','lstat','fstat']) {
  fs[name + 'Sync'] = (path, options) => {
    options = statOptions(options, name !== 'fstat');
    if (name === 'fstat') {
      if (!Number.isSafeInteger(path) || path < 0) throw new TypeError('Expected a nonnegative file descriptor');
    } else path = filePath(path);
    let stat;
    try { stat = call(name, path); }
    catch (error) {
      if (options.throwIfNoEntry === false && ['ENOENT','ENOTDIR'].includes(error.code)) return;
      throw error;
    }
    const types = {file:fs.constants.S_IFREG,directory:fs.constants.S_IFDIR,symlink:fs.constants.S_IFLNK,character:fs.constants.S_IFCHR,fifo:fs.constants.S_IFIFO,socket:fs.constants.S_IFSOCK};
    if (stat.mode !== undefined) stat.mode |= types[stat.type];
    for (const field of ['atime','mtime','ctime']) if (stat[field + 'Ms'] !== undefined) stat[field] = new Date(stat[field + 'Ms']);
    return Object.assign(new Stats(), stat);
  };
  fs[name] = (path, options, callback) => {
    if (typeof options === 'function') { callback = options; options = undefined; }
    if (typeof callback !== 'function') throw new TypeError('Callback must be a function');
    if (name === 'fstat') {
      if (!Number.isSafeInteger(path) || path < 0) throw new TypeError('Expected a nonnegative file descriptor');
    } else path = filePath(path);
    statOptions(options, false);
    setImmediate(() => {
      let stat;
      try { stat = fs[name + 'Sync'](path); }
      catch (error) { return callback(error); }
      return callback(null, stat);
    });
  };
  if (name !== 'fstat') fs.promises[name] = async (path, options) => { statOptions(options, false); return fs[name + 'Sync'](path); };
}
`;
