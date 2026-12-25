export interface Pipe {
  capacity: number;
  bytes: number[];
  position: number;
  readers: number;
  writers: number;
}

export function createPipe(capacity: number): Pipe {
  if (!Number.isSafeInteger(capacity) || capacity <= 0) throw new RangeError('Invalid pipe capacity');
  return { capacity, bytes: [], position: 0, readers: 1, writers: 1 };
}

export function validatePipe(value: unknown, maximum: number): asserts value is Pipe {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Invalid pipe snapshot');
  const pipe = value as Partial<Pipe>;
  if (!Number.isSafeInteger(pipe.capacity) || pipe.capacity! <= 0 || pipe.capacity! > maximum ||
    !Array.isArray(pipe.bytes) || pipe.bytes.length > pipe.capacity! ||
    !pipe.bytes.every(byte => Number.isInteger(byte) && byte >= 0 && byte <= 255) ||
    !Number.isSafeInteger(pipe.position) || pipe.position! < 0 || (pipe.bytes.length === 0 ? pipe.position !== 0 : pipe.position! >= pipe.bytes.length) ||
    !Number.isSafeInteger(pipe.readers) || pipe.readers! < 0 || !Number.isSafeInteger(pipe.writers) || pipe.writers! < 0 ||
    pipe.readers === 0 && pipe.writers === 0 && pipe.bytes.length !== 0) throw new TypeError('Invalid pipe snapshot');
}

export function retainPipe(pipe: Pipe, endpoint: 'read' | 'write'): void {
  const key = endpoint === 'read' ? 'readers' : 'writers';
  if (pipe[key] === 0) throw new Error('Pipe endpoint is closed');
  if (pipe[key] === Number.MAX_SAFE_INTEGER) throw new RangeError('Pipe endpoint count exceeded');
  pipe[key]++;
}

export function releasePipe(pipe: Pipe, endpoint: 'read' | 'write'): void {
  const key = endpoint === 'read' ? 'readers' : 'writers';
  if (pipe[key] === 0) throw new Error('Pipe endpoint is closed');
  pipe[key]--;
  if (pipe.readers === 0 && pipe.writers === 0) { pipe.bytes = []; pipe.position = 0; }
}

export function readPipe(pipe: Pipe, size: number): { kind: 'read'; bytes: Uint8Array } | { kind: 'blocked' | 'eof' } {
  if (!Number.isSafeInteger(size) || size < 0) throw new RangeError('Invalid pipe read size');
  if (pipe.readers === 0) throw new Error('Pipe read endpoint is closed');
  const length = Math.min(size, pipe.bytes.length - pipe.position);
  if (size !== 0 && length === 0) return { kind: pipe.writers === 0 ? 'eof' : 'blocked' };
  const bytes = Uint8Array.from(pipe.bytes.slice(pipe.position, pipe.position + length));
  pipe.position += length;
  if (pipe.position === pipe.bytes.length) { pipe.bytes = []; pipe.position = 0; }
  return { kind: 'read', bytes };
}

export function writePipe(pipe: Pipe, bytes: Uint8Array, offset: number): { kind: 'written'; count: number } | { kind: 'blocked' | 'broken' } {
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > bytes.byteLength) throw new RangeError('Invalid pipe write offset');
  if (pipe.writers === 0) throw new Error('Pipe write endpoint is closed');
  if (offset === bytes.byteLength) return { kind: 'written', count: 0 };
  if (pipe.readers === 0) return { kind: 'broken' };
  const available = pipe.capacity - (pipe.bytes.length - pipe.position);
  // Writes within PIPE_BUF must fit as one operation; larger writes can progress partially.
  if (available === 0 || bytes.byteLength <= Math.min(4096, pipe.capacity) && bytes.byteLength - offset > available) return { kind: 'blocked' };
  if (pipe.position !== 0) { pipe.bytes = pipe.bytes.slice(pipe.position); pipe.position = 0; }
  const count = Math.min(bytes.byteLength - offset, available);
  for (let index = offset; index < offset + count; index++) pipe.bytes.push(bytes[index]!);
  return { kind: 'written', count };
}
