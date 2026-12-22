/** CPython's public process API, backed only by the explicitly granted virtual capability. */
export const pythonSubprocessModule = /* @__PURE__ */ (() => String.raw`
import errno as _process_errno
import io as _process_io
import time as _process_time
import operator as _process_operator

_virtual_subprocess_enabled = None

class CaptureLimitExceeded(subprocess.SubprocessError):
    pass

subprocess.CaptureLimitExceeded = CaptureLimitExceeded

def _output_descriptor(stream):
    if stream in (None, subprocess.PIPE, subprocess.DEVNULL, subprocess.STDOUT):
        return None
    if isinstance(stream, int):
        raise NotImplementedError('Pass a guest file object for output redirection')
    descriptor = stream.fileno()
    try:
        os.write(descriptor, b'')
    except OSError as error:
        if error.errno != _process_errno.EBADF:
            raise
        # A child can inherit a read-only descriptor; only its writes fail.
        return -1
    return descriptor

def _write_output(descriptor, data):
    data = memoryview(bytes(data))
    while data:
        count = os.write(descriptor, data)
        if count <= 0:
            raise OSError(_process_errno.EIO, 'Output write made no progress')
        data = data[count:]

def _has_virtual_subprocess():
    global _virtual_subprocess_enabled
    if _virtual_subprocess_enabled is None:
        try:
            from safe_host import call, HostError
        except ImportError:
            _virtual_subprocess_enabled = False
        else:
            try:
                _virtual_subprocess_enabled = call('subprocess', {'op':'available'}) is True
            except HostError:
                _virtual_subprocess_enabled = False
    return _virtual_subprocess_enabled

class _ProcessPipe(_process_io.RawIOBase):
    def __init__(self, process, stream):
        self.process, self.stream = process, stream
        self.pending = bytearray()
    def readable(self):
        return self.stream != 'stdin'
    def writable(self):
        return self.stream == 'stdin'
    def readinto(self, target):
        self._checkClosed()
        if not self.readable():
            raise _process_io.UnsupportedOperation('not readable')
        if not len(target):
            return 0
        if not self.pending:
            if self.stream in self.process._eof:
                return 0
            self.pending.extend(self.process._call('read', stream=self.stream))
            if not self.pending:
                self.process._eof.add(self.stream)
                self.process._release_if_closed()
        count = min(len(target), len(self.pending))
        target[:count] = self.pending[:count]
        del self.pending[:count]
        return count
    def write(self, data):
        self._checkClosed()
        if not self.writable():
            raise _process_io.UnsupportedOperation('not writable')
        data = memoryview(data).cast('B')
        count = 0
        while count < len(data):
            chunk = data[count:count + self.process._chunk_size]
            count += self.process._call('write', input=list(chunk))
        return count
    def close(self):
        if not self.closed:
            try:
                if not self.process._released:
                    self.process._call('close', stream=self.stream)
            finally:
                super().close()
                self.process._release_if_closed()

class _Popen:
    def __init__(self, args, bufsize=-1, executable=None, stdin=None, stdout=None,
                 stderr=None, preexec_fn=None, close_fds=True, shell=False,
                 cwd=None, env=None, universal_newlines=None, startupinfo=None,
                 creationflags=0, restore_signals=True, start_new_session=False,
                 pass_fds=(), *, user=None, group=None, extra_groups=None,
                 encoding=None, errors=None, text=None, umask=-1, pipesize=-1,
                 process_group=None):
        if (preexec_fn is not None or not close_fds or startupinfo is not None or
            creationflags or not restore_signals or start_new_session or pass_fds or
            user is not None or group is not None or extra_groups is not None or
            umask != -1 or pipesize != -1 or process_group not in (None, -1)):
            raise NotImplementedError('OS process controls are unavailable for virtual subprocesses')
        if text is not None and universal_newlines is not None and bool(text) != bool(universal_newlines):
            raise ValueError('text and universal_newlines disagree')
        if not isinstance(bufsize, int):
            raise TypeError('bufsize must be an integer')
        self.args, self.returncode = args, None
        self.stdin = self.stdout = self.stderr = None
        self.encoding, self.errors = encoding or 'utf-8', errors or 'strict'
        self.text_mode = bool(text or universal_newlines or encoding or errors)
        self._communicating = False
        self._communicated = False
        self._input = None
        self._input_offset = 0
        self._output = bytearray()
        self._diagnostic = bytearray()
        self._released = False
        self._eof = set()
        def path(value):
            return os.fsdecode(os.fspath(value))
        if shell:
            if not isinstance(args, (str, bytes)):
                raise NotImplementedError('shell=True requires a script string')
            argv = [path(executable) if executable else 'sh', '-c', os.fsdecode(args)]
        else:
            argv = [path(args)] if isinstance(args, (str, bytes, os.PathLike)) else [path(arg) for arg in args]
            if not argv:
                raise ValueError('args must not be empty')
            if executable is not None:
                raise NotImplementedError('executable replacement is unavailable')
        modes = {None:'inherit', subprocess.PIPE:'pipe', subprocess.DEVNULL:'null'}
        if stdin not in modes or stdout == subprocess.STDOUT:
            raise NotImplementedError('Unsupported standard input or output stream')
        self._output_fd = _output_descriptor(stdout)
        self._diagnostic_fd = _output_descriptor(stderr)
        if self._output_fd is not None and self._diagnostic_fd == self._output_fd:
            stderr = subprocess.STDOUT
            self._diagnostic_fd = None
        self._capture_stdout = stdout == subprocess.PIPE
        self._capture_stderr = stderr == subprocess.PIPE
        if not _has_virtual_subprocess():
            raise NotImplementedError('This invocation has no virtual subprocess capability')
        from safe_host import call
        self._host_call = call
        request = dict(op='spawn', argv=argv, cwd=path(cwd) if cwd is not None else os.getcwd(),
                       env={os.fsdecode(k):os.fsdecode(v) for k,v in (os.environ if env is None else env).items()},
                       stdin=modes[stdin], stdout='unwritable' if self._output_fd == -1 else 'pipe' if self._output_fd is not None else modes[stdout],
                       stderr='stdout' if stderr == subprocess.STDOUT else 'unwritable' if self._diagnostic_fd == -1 else 'pipe' if self._diagnostic_fd is not None else modes[stderr])
        result = call('subprocess', request)
        if 'error' in result:
            failure = result['error']
            raise OSError(getattr(_process_errno, failure['code']), failure['message'], failure.get('filename'))
        self.pid, self._chunk_size = result['pid'], result['chunkSize']
        self._capture_limited = result.get('captureLimited', False)
        try:
            for name, mode in (('stdin',stdin), ('stdout',stdout), ('stderr',stderr)):
                if mode != subprocess.PIPE:
                    continue
                raw = _ProcessPipe(self, name)
                stream = raw
                if bufsize != 0:
                    size = bufsize if bufsize > 1 else _process_io.DEFAULT_BUFFER_SIZE
                    stream = _process_io.BufferedWriter(raw, size) if name == 'stdin' else _process_io.BufferedReader(raw, size)
                if self.text_mode:
                    stream = _process_io.TextIOWrapper(stream, encoding=self.encoding, errors=self.errors,
                                                       write_through=True, line_buffering=bufsize == 1)
                setattr(self, name, stream)
        except BaseException:
            self._call('release')
            self._released = True
            raise
    def _call(self, operation, **fields):
        result = self._host_call('subprocess', dict(op=operation, pid=self.pid, **fields))
        if isinstance(result, dict) and 'error' in result:
            failure = result['error']
            if failure['code'] == 'CAPTURE_LIMIT':
                self._released = True
                self.returncode = -9
                self._output.clear()
                self._diagnostic.clear()
                self._input = None
                for stream in (self.stdin, self.stdout, self.stderr):
                    if stream is not None and not stream.closed:
                        stream.close()
                raise CaptureLimitExceeded(failure['message'])
            raise OSError(getattr(_process_errno, failure['code']), failure['message'])
        return result
    def poll(self):
        if self.returncode is None:
            self.returncode = self._call('poll')['returncode']
        self._release_if_closed()
        return self.returncode
    def _timeout(self, timeout):
        if timeout is not None and (not isinstance(timeout, (int,float)) or not math.isfinite(timeout)):
            raise ValueError('timeout must be finite')
        return {} if timeout is None else {'timeoutMs': min(2147483647, max(0, timeout * 1000))}
    def wait(self, timeout=None):
        if not self._communicated and (self._output_fd is not None or self._diagnostic_fd is not None):
            self.communicate(timeout=timeout)
        if self.returncode is None:
            result = self._call('wait', **self._timeout(timeout))
            if result.get('timeout'):
                raise subprocess.TimeoutExpired(self.args, timeout)
            self.returncode = result['returncode']
        self._release_if_closed()
        return self.returncode
    def _release_if_closed(self):
        if self._communicating and not self._communicated:
            return
        if not self._communicated and (self._output_fd is not None or self._diagnostic_fd is not None):
            return
        if not self._released and self.returncode is not None and all(stream is None or stream.closed or name in self._eof for name,stream in (('stdin',self.stdin),('stdout',self.stdout),('stderr',self.stderr))):
            self._call('release')
            self._released = True
    def send_signal(self, signal):
        if self.poll() is None:
            self._call('signal', signal=_process_operator.index(signal))
    def terminate(self):
        self.send_signal(15)
    def kill(self):
        self.send_signal(9)
    def communicate(self, input=None, timeout=None):
        self._timeout(timeout)
        try:
            if self._communicated:
                if input is not None:
                    raise ValueError('Cannot send input after starting communication')
                return self._communication_result()
            if self._communicating and input is not None:
                raise ValueError('Cannot send input after starting communication')
            if not self._communicating:
                if input is not None and self.stdin is None:
                    raise ValueError('stdin must be PIPE for input')
                if input and self.stdin.closed:
                    raise ValueError('I/O operation on closed file')
                if input is not None:
                    if self.text_mode:
                        input = input.encode(self.encoding, self.errors)
                    elif not isinstance(input, (bytes,bytearray,memoryview)):
                        raise TypeError('binary input must be bytes')
                    self._input = memoryview(input).cast('B')
                if self.stdin is not None and not self.stdin.closed:
                    self.stdin.flush()
                self._communicating = True
                if timeout is None and self.stdin is None and (self.stdout is None) != (self.stderr is None) and self._output_fd is None and self._diagnostic_fd is None:
                    # A lone pipe needs no multiplexing. Preserve bytes or decoded
                    # text already buffered by an earlier public stream read.
                    stream = self.stdout if self.stdout is not None else self.stderr
                    with (_process_io.StringIO() if self.text_mode else _process_io.BytesIO()) as captured:
                        while True:
                            chunk = stream.read(self._chunk_size)
                            if not chunk:
                                break
                            if self._capture_limited:
                                self._call('capture', bytes=len(chunk.encode('utf-8', 'surrogatepass') if isinstance(chunk, str) else chunk))
                            captured.write(chunk)
                        output = captured.getvalue()
                    stream.close()
                    self.wait()
                    if stream is self.stdout:
                        self._output = output
                    else:
                        self._diagnostic = output
                    self._communicated = True
                    self._release_if_closed()
                    return self._communication_result()
            deadline = None if timeout is None else _process_time.monotonic() + timeout
            while not self._released:
                remaining = None if deadline is None else deadline - _process_time.monotonic()
                data = self._input[self._input_offset:self._input_offset + self._chunk_size] if self._input is not None else b''
                result = self._call('exchange', input=list(data), eof=not len(data), **self._timeout(remaining))
                self._input_offset += result['written']
                if self._capture_limited:
                    count = (len(result['stdout']) if self._capture_stdout else 0) + (len(result['stderr']) if self._capture_stderr else 0)
                    if count:
                        self._call('capture', bytes=count)
                if self._output_fd is None:
                    self._output.extend(result['stdout'])
                else:
                    _write_output(self._output_fd, result['stdout'])
                if self._diagnostic_fd is None:
                    self._diagnostic.extend(result['stderr'])
                else:
                    _write_output(self._diagnostic_fd, result['stderr'])
                self.returncode = result['returncode']
                if result['done']:
                    break
                if result['timeout'] or deadline is not None and _process_time.monotonic() >= deadline:
                    raise subprocess.TimeoutExpired(self.args, timeout, output=bytes(self._output) if self._capture_stdout else None,
                                                    stderr=bytes(self._diagnostic) if self._capture_stderr else None)
            for stream in (self.stdin,self.stdout,self.stderr):
                if stream is not None and not stream.closed:
                    stream.close()
            self._communicated = True
            self._input = None
            self._release_if_closed()
            return self._communication_result()
        except subprocess.TimeoutExpired:
            # Partial output remains reserved for a later communicate() retry.
            raise
        except BaseException:
            if self._communicating and not self._released:
                self._call('release')
                self._released = True
                self.returncode = -9
                self._output.clear()
                self._diagnostic.clear()
                self._input = None
            raise
    def _communication_result(self):
        def decode(value, capture):
            if not capture:
                return None
            if isinstance(value, str):
                return value
            data = bytes(value)
            return data.decode(self.encoding,self.errors).replace('\r\n','\n').replace('\r','\n') if self.text_mode else data
        return decode(self._output,self._capture_stdout), decode(self._diagnostic,self._capture_stderr)
    def __enter__(self):
        return self
    def __exit__(self, exc_type, value, traceback):
        try:
            for stream in (self.stdout,self.stderr,self.stdin):
                if stream is not None and not stream.closed:
                    stream.close()
            if exc_type is not None:
                self.kill()
            self.wait()
        finally:
            if not self._released:
                self._call('release')
                self._released = True
`)();
