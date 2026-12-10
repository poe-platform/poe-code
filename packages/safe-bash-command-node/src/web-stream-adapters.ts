/** Node and Web stream queues share guest values, never host stream objects. */
export const webStreamAdaptersSource = String.raw`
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
