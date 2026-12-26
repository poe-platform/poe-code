/** Node and Web stream queues share guest values, never host stream objects. */
export const webStreamAdaptersSource = String.raw`
builtins.stream.Writable.toWeb = input => {
  if (typeof input?._writableState !== 'object') throw Object.assign(new TypeError('Expected a Writable stream'), {code:'ERR_INVALID_ARG_TYPE'});
  if (input.destroyed || !input.writable) {
    const web = new WritableStream();
    web.close();
    return web;
  }
  let pendingWrite, pendingClose;
  const onDrain = () => { pendingWrite?.resolve(); pendingWrite = undefined; };
  return new WritableStream({
    start(controller) {
      const cleanup = builtins.stream.finished(input, {readable:false}, error => {
        cleanup();
        input.removeListener('drain', onDrain);
        // Legacy streams may report an error again after their close event.
        input.on('error', () => {});
        if (error?.code === 'ERR_STREAM_PREMATURE_CLOSE') error = Object.assign(new Error('The operation was aborted', {cause:error}), {name:'AbortError',code:'ABORT_ERR'});
        if (!error && !pendingClose) error = Object.assign(new Error('The operation was aborted'), {name:'AbortError',code:'ABORT_ERR'});
        if (error) {
          pendingWrite?.reject(error);
          pendingClose?.reject(error);
          controller.error(error);
        } else pendingClose.resolve();
        pendingWrite = pendingClose = undefined;
      });
      input.on('drain', onDrain);
    },
    write(chunk) {
      if (!input.write(chunk)) return new Promise((resolve, reject) => { pendingWrite = {resolve, reject}; });
    },
    close() {
      return new Promise((resolve, reject) => {
        pendingClose = {resolve, reject};
        input.end();
      });
    },
    abort(reason) { input.destroy(reason); },
  }, {highWaterMark:input.writableHighWaterMark});
};

builtins.stream.Writable.fromWeb = (input, options = {}) => {
  if (!(input instanceof WritableStream)) throw Object.assign(new TypeError('Expected a WritableStream'), {code:'ERR_INVALID_ARG_TYPE'});
  if (options === null || typeof options !== 'object' || Array.isArray(options)) throw Object.assign(new TypeError('Expected options to be an object'), {code:'ERR_INVALID_ARG_TYPE'});
  const {highWaterMark, decodeStrings = true, objectMode = false, signal} = options;
  for (const value of [decodeStrings, objectMode]) {
    if (typeof value !== 'boolean') throw Object.assign(new TypeError('Expected a boolean stream option'), {code:'ERR_INVALID_ARG_TYPE'});
  }
  const writer = input.getWriter();
  let closed = false, output;
  try {
    output = new builtins.stream.Writable({
      highWaterMark, decodeStrings, objectMode, signal,
      write(chunk, encoding, callback) {
        writer.ready.then(() => writer.write(chunk)).then(() => callback(), callback);
      },
      final(callback) { writer.close().then(() => callback(), callback); },
      destroy(error, callback) {
        if (closed) { callback(error); return; }
        const done = () => callback(error);
        (error == null ? writer.close() : writer.abort(error)).then(done, done);
      },
    });
  } catch (error) {
    writer.closed.catch(() => {});
    writer.releaseLock();
    throw error;
  }
  writer.closed.then(() => {
    closed = true;
    if (!output.writableEnded) output.destroy(Object.assign(new Error('Premature close'), {code:'ERR_STREAM_PREMATURE_CLOSE'}));
  }, error => {
    closed = true;
    output.destroy(error);
  });
  return output;
};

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
