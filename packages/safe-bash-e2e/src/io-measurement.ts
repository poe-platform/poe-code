export interface IoOperationMeasurement {
  calls: number;
  failures: number;
  elapsedMs: number;
  requestedBytes: number;
  transferredBytes: number;
  emptyReads: number;
  smallReads: number;
  transferSizes: Record<string, number>;
}

export interface IoReadRange {
  inode: number;
  offset: string;
  requestedBytes: number;
  returnedBytes: number;
  calls: number;
}

export interface IoFileMeasurement {
  inode: number;
  /** First observed spelling; a later rename can change it. Not an identity proof. */
  openedAs?: string;
  anonymous: boolean;
  readBytes: number;
  writeBytes: number;
  readCalls: number;
  writeCalls: number;
}

export interface FilesystemMeasurement {
  elapsedMs: number;
  calls: number;
  failures: number;
  inFlight: number;
  maxInFlight: number;
  readBytes: number;
  writeBytes: number;
  repeatedReadRanges: number;
  readRangesTruncated: boolean;
  readRanges: IoReadRange[];
  filesTruncated: boolean;
  files: IoFileMeasurement[];
  operations: Record<string, IoOperationMeasurement>;
}

/** Instrument an exclusively owned asynchronous filesystem in place, retaining
 * its object identity and optional methods. Counts are filesystem calls, not SQL queries.
 * Injected latency models one remote round trip per call, including cleanup.
 * Install after fixture setup; restore before validation and filesystem disposal.
 */
export function measureFilesystem(fs: object, options: {
  latencyMs?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
} = {}): { snapshot(): FilesystemMeasurement; restore(): void } {
  const latencyMs = options.latencyMs ?? 0;
  if (!Number.isFinite(latencyMs) || latencyMs < 0) throw new RangeError("latencyMs must be finite and nonnegative");
  const now = options.now ?? (() => performance.now());
  const sleep = options.sleep ?? (ms => new Promise(resolve => setTimeout(resolve, ms)));
  const started = now();
  let ended: number | undefined;
  const state: FilesystemMeasurement = {
    elapsedMs: 0, calls: 0, failures: 0, inFlight: 0, maxInFlight: 0,
    readBytes: 0, writeBytes: 0, repeatedReadRanges: 0, readRangesTruncated: false,
    readRanges: [], filesTruncated: false, files: [], operations: Object.create(null) as Record<string, IoOperationMeasurement>,
  };
  const inodes = new WeakMap<object, IoFileMeasurement>();
  const file = (inode: unknown): IoFileMeasurement | undefined => {
    if (typeof inode !== "object" || inode === null) return undefined;
    let entry = inodes.get(inode);
    if (!entry) {
      if (state.files.length >= 10000) { state.filesTruncated = true; return undefined; }
      entry = { inode: state.files.length, anonymous: false, readBytes: 0, writeBytes: 0, readCalls: 0, writeCalls: 0 };
      inodes.set(inode, entry);
      state.files.push(entry);
    }
    return entry;
  };
  if ("root" in fs) {
    const root = file(fs.root);
    if (root) root.openedAs = "/";
  }
  const ranges = new Map<string, IoReadRange>();
  const restorations: Array<() => void> = [];
  const descriptors = new Map<string, PropertyDescriptor>();
  for (let owner = fs; owner && owner !== Object.prototype; owner = Object.getPrototypeOf(owner)) {
    for (const [name, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(owner))) {
      if (name !== "constructor" && !descriptors.has(name)) descriptors.set(name, descriptor);
    }
  }
  for (const [name, descriptor] of descriptors) {
    const original: unknown = descriptor.value;
    if (typeof original !== "function") continue;
    if (Object.hasOwn(fs, name) && !descriptor.configurable && !descriptor.writable) throw new TypeError(`Cannot instrument filesystem method ${name}`);
    if (!Object.hasOwn(fs, name) && !Object.isExtensible(fs)) throw new TypeError(`Cannot instrument inherited filesystem method ${name}`);
  }
  for (const [name, descriptor] of descriptors) {
    const original: unknown = descriptor.value;
    if (typeof original !== "function") continue;
    const measured = async (...args: unknown[]): Promise<unknown> => {
      const entry = state.operations[name] ??= {
        calls: 0, failures: 0, elapsedMs: 0, requestedBytes: 0,
        transferredBytes: 0, emptyReads: 0, smallReads: 0, transferSizes: {},
      };
      entry.calls++;
      state.calls++;
      state.inFlight++;
      state.maxInFlight = Math.max(state.maxInFlight, state.inFlight);
      const start = now();
      const input = name === "write" ? args[3] : name === "append" || name === "writeChild" ? args[2] : undefined;
      if (name === "read" && typeof args[3] === "number") entry.requestedBytes += args[3];
      if (input instanceof Uint8Array) entry.requestedBytes += input.byteLength;
      const transfer = (bytes: number): void => {
        entry.transferredBytes += bytes;
        const bucket = bytes === 0 ? "0" : bytes <= 64 ? "1-64" : bytes <= 4096 ? "65-4096"
          : bytes <= 65536 ? "4097-65536" : ">65536";
        entry.transferSizes[bucket] = (entry.transferSizes[bucket] ?? 0) + 1;
      };
      const publication = (source: unknown): unknown => {
        if (typeof source !== "object" || source === null || !(Symbol.asyncIterator in source)) return source;
        return { async *[Symbol.asyncIterator]() {
          for await (const bytes of source as AsyncIterable<Uint8Array>) {
            if (bytes instanceof Uint8Array) {
              entry.requestedBytes += bytes.byteLength;
              state.writeBytes += bytes.byteLength;
              transfer(bytes.byteLength);
            }
            yield bytes;
          }
        } };
      };
      try {
        if (latencyMs) await sleep(latencyMs);
        if (name === "publish") args[2] = publication(args[2]);
        else if (name === "publishBatch" && Array.isArray(args[0])) {
          args[0] = args[0].map((file: unknown) => typeof file === "object" && file !== null && "source" in file
            ? { ...file, source: publication(file.source) } : file);
        }
        const value: unknown = await Reflect.apply(original, fs, args);
        if ((name === "lookup" || name === "create" || name === "createAnonymous")
          && typeof value === "object" && value !== null && "ino" in value) {
          const entry = file(value.ino);
          if (entry) {
            entry.anonymous ||= name === "createAnonymous";
            const parent = file(args[0]);
            if (name !== "createAnonymous" && args[1] instanceof Uint8Array && parent?.openedAs !== undefined) {
              entry.openedAs ??= (parent.openedAs === "/" ? "/" : parent.openedAs + "/") + new TextDecoder().decode(args[1]);
            }
          }
        }
        const reading = name === "read" || name === "readAll" || name === "readChild";
        let transferred: number | undefined;
        if (reading && value instanceof Uint8Array) {
          transferred = value.byteLength;
          state.readBytes += transferred;
          if (name !== "readChild") {
            const entry = file(args[0]);
            if (entry) { entry.readBytes += transferred; entry.readCalls++; }
          }
          if (transferred === 0) entry.emptyReads++;
          else if (transferred <= 4096) entry.smallReads++;
          if (name === "read" && typeof args[0] === "object" && args[0] !== null
            && typeof args[2] === "bigint" && typeof args[3] === "number") {
            const inode = file(args[0])?.inode;
            if (inode === undefined) state.readRangesTruncated = true;
            else {
              const offset = args[2].toString();
              const key = `${inode}:${offset}:${args[3]}`;
              const previous = ranges.get(key);
              if (previous) {
                previous.calls++;
                previous.returnedBytes += transferred;
                state.repeatedReadRanges++;
              } else if (ranges.size < 10000) {
                const range = { inode, offset, requestedBytes: args[3], returnedBytes: transferred, calls: 1 };
                ranges.set(key, range);
                state.readRanges.push(range);
              } else state.readRangesTruncated = true;
            }
          }
        } else if (input instanceof Uint8Array) {
          if (name === "write" && typeof value === "number") transferred = value;
          else if (name === "writeChild") transferred = input.byteLength;
          else if (name === "append" && typeof value === "object" && value !== null && "count" in value
            && typeof value.count === "number") transferred = value.count;
          state.writeBytes += transferred ?? 0;
          if (name !== "writeChild") {
            const entry = file(args[0]);
            if (entry) { entry.writeBytes += transferred ?? 0; entry.writeCalls++; }
          }
        }
        if (transferred !== undefined) transfer(transferred);
        return value;
      } catch (error) {
        entry.failures++;
        state.failures++;
        throw error;
      } finally {
        entry.elapsedMs += now() - start;
        state.inFlight--;
      }
    };
    const own = Object.getOwnPropertyDescriptor(fs, name);
    Object.defineProperty(fs, name, { ...descriptor, ...(own ? {} : { configurable: true }), value: measured });
    restorations.push(() => {
      if (Object.getOwnPropertyDescriptor(fs, name)?.value !== measured) return;
      if (own) Object.defineProperty(fs, name, own);
      else Reflect.deleteProperty(fs, name);
    });
  }
  return {
    snapshot() { return structuredClone({ ...state, elapsedMs: (ended ?? now()) - started }); },
    restore() {
      ended ??= now();
      for (const restore of restorations) restore();
    },
  };
}
