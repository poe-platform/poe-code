/** Node and Web stream queues share guest values, never host stream objects. */
export const webStreamAdaptersSource = String.raw`
builtins.stream.Readable.fromWeb = (input, options = {}) => {
  if (!(input instanceof ReadableStream)) throw Object.assign(new TypeError('Expected a ReadableStream'), {code:'ERR_INVALID_ARG_TYPE'});
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw Object.assign(new TypeError('Expected an options object'), {code:'ERR_INVALID_ARG_TYPE'});
  const {highWaterMark, encoding, objectMode = false, signal} = options;
  if (encoding !== undefined && !Buffer.isEncoding(encoding)) throw Object.assign(new TypeError('Invalid options.encoding'), {code:'ERR_INVALID_ARG_VALUE'});
  if (typeof objectMode !== 'boolean') throw Object.assign(new TypeError('Expected a boolean options.objectMode'), {code:'ERR_INVALID_ARG_TYPE'});
  const reader = input.getReader();
  let closed = false;
  const readable = new builtins.stream.Readable({
    highWaterMark, encoding, objectMode, signal,
    read() {
      reader.read().then(
        ({value, done}) => readable.push(done ? null : value),
        error => readable.destroy(error),
      );
    },
    destroy(error, callback) {
      const done = () => {
        try { callback(error); }
        catch (failure) { process.nextTick(() => { throw failure; }); }
      };
      if (closed) done();
      else reader.cancel(error).then(done, done);
    },
  });
  reader.closed.then(
    () => { closed = true; },
    error => { closed = true; readable.destroy(error); },
  );
  return readable;
};
builtins.stream.Readable.toWeb = (input, options) => {
  if (typeof input?._readableState !== 'object') throw Object.assign(new TypeError('Expected a Readable stream'), {code:'ERR_INVALID_ARG_TYPE'});
  if (input.destroyed || !input.readable) return new ReadableStream({start(controller) { controller.close(); }});
  const objectMode = input.readableObjectMode;
  let stopped = false;
  return new ReadableStream({
    start(controller) {
      input.pause();
      const onData = chunk => {
        if (stopped) return;
        if (!objectMode && Buffer.isBuffer(chunk)) chunk = new Uint8Array(chunk);
        try {
          controller.enqueue(chunk);
          if (controller.desiredSize <= 0) input.pause();
        } catch (error) {
          stopped = true;
          controller.error(error);
          input.destroy(error);
        }
      };
      const cleanup = builtins.stream.finished(input, error => {
        cleanup();
        input.removeListener('data', onData);
        // Legacy streams may report an error again after their close event.
        input.on('error', () => {});
        if (stopped) return;
        stopped = true;
        if (error?.code === 'ERR_STREAM_PREMATURE_CLOSE') error = Object.assign(new Error('The operation was aborted', {cause:error}), {name:'AbortError',code:'ABORT_ERR'});
        if (error) controller.error(error);
        else controller.close();
      });
      input.on('data', onData);
    },
    pull() { input.resume(); },
    cancel(reason) { stopped = true; input.destroy(reason); },
  }, options?.strategy || {highWaterMark:input.readableHighWaterMark, size:objectMode ? () => 1 : chunk => chunk.byteLength});
};
`;
