export interface Transport {
  readable: NodeJS.ReadableStream;
  writable: NodeJS.WritableStream;
}
