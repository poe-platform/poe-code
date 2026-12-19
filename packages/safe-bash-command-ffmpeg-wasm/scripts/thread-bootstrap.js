/* global ENVIRONMENT_IS_NODE, ENVIRONMENT_IS_PTHREAD, Module, worker_threads */
if (ENVIRONMENT_IS_NODE && !ENVIRONMENT_IS_PTHREAD && Module['workerSource']) {
  const NodeWorker = worker_threads.Worker;
  global.Worker = class extends NodeWorker {
    constructor(_url, options) {
      super(Module['workerSource'], { ...options, eval: true });
    }
  };
}

if (!ENVIRONMENT_IS_PTHREAD) {
  // Pthread syscalls use this table directly, bypassing instantiateWasm's hooks.
  // Keep directory reads on the mounted filesystem's retained directory handle.
  (Module['preRun'] ??= []).push(() => {
    const index = proxiedFunctionTable.indexOf(___syscall_getdents64);
    const getdents = proxiedFunctionTable[index];
    proxiedFunctionTable[index] = (fd, pointer, length) => {
      try {
        const stream = FS.getStreamChecked(fd);
        return stream.stream_ops.getdents
          ? stream.stream_ops.getdents(stream, pointer, length)
          : getdents(fd, pointer, length);
      } catch (error) {
        if (error.name === 'ErrnoError') return -error.errno;
        throw error;
      }
    };
  });
}
/* global proxiedFunctionTable, ___syscall_getdents64, FS */
