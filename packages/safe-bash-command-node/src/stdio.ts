/** Stdio streams own guest state; the invocation owns their host endpoints. */
export const stdioSource = String.raw`
process.stdin = new builtins.stream.Readable({
  highWaterMark: 65536,
  read(size) {
    setImmediate(() => {
      if (this.destroyed) return;
      let bytes;
      try { bytes = Buffer.from(call('input', Math.min(Math.max(1, size), 65536))); }
      catch (error) { this.destroy(error); return; }
      this.push(bytes.length ? bytes : null);
    });
  },
  destroy(error, callback) {
    setImmediate(() => {
      try { call('inputClose'); } catch (failure) { error ??= failure; }
      callback(error);
    });
  },
});
process.stdin.fd = 0;
for (const [name, fd] of [['stdout', 1], ['stderr', 2]]) {
  process[name] = new builtins.stream.Writable({
    highWaterMark: 65536,
    write(chunk, encoding, callback) {
      try {
        for (let offset = 0; offset < chunk.length; offset += 65536) {
          call('output', Array.from(chunk.subarray(offset, offset + 65536)), fd === 2);
        }
      } catch (error) { return callback(error); }
      callback();
    },
  });
  process[name].fd = fd;
}
`;
