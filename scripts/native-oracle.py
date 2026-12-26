"""Runs only inside native-oracle.mjs's disposable mount/PID namespace."""
import base64
import json
import os
import resource
import selectors
import signal
import stat
import subprocess
import sys

MAX_BYTES = 16 * 1024 * 1024
MAX_ENTRIES = 4096

# Inherited hard limits apply to every descendant, including new sessions.
for kind, limit in [(resource.RLIMIT_AS, 256 * 1024 * 1024),
                    (resource.RLIMIT_FSIZE, MAX_BYTES), (resource.RLIMIT_NPROC, 32),
                    (resource.RLIMIT_NOFILE, 64), (resource.RLIMIT_CPU, 3),
                    (resource.RLIMIT_CORE, 0)]:
    resource.setrlimit(kind, (limit, limit))
os.umask(0o022)
request = json.load(sys.stdin)
entries = request["entries"]
for entry in entries:
    path = entry["path"]
    if entry["type"] == "directory":
        os.mkdir(path, 0o700)
    elif entry["type"] == "file":
        with open(path, "xb") as output:
            output.write(base64.b64decode(entry["data"]))
for entry in entries:
    if entry["type"] == "symlink":
        os.symlink(entry["target"], entry["path"])
    elif entry["type"] == "hardlink":
        os.link(entry["target"], entry["path"])
for entry in reversed(entries):
    if entry["type"] != "symlink":
        os.chmod(entry["path"], entry["mode"])
        os.utime(entry["path"], (entry["atime"], entry["mtime"]))

child = subprocess.Popen([request["command"], *request["args"]],
                         stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                         stderr=subprocess.PIPE, start_new_session=True)
selector = selectors.DefaultSelector()
pending = memoryview(base64.b64decode(request["input"]))
if pending:
    os.set_blocking(child.stdin.fileno(), False)
    selector.register(child.stdin, selectors.EVENT_WRITE)
else:
    child.stdin.close()
selector.register(child.stdout, selectors.EVENT_READ)
selector.register(child.stderr, selectors.EVENT_READ)
streams = {child.stdout: bytearray(), child.stderr: bytearray()}
captured = 0
try:
    while selector.get_map():
        for key, events in selector.select():
            stream = key.fileobj
            if events & selectors.EVENT_WRITE:
                try:
                    pending = pending[os.write(stream.fileno(), pending[:65536]):]
                except BrokenPipeError:
                    pending = pending[:0]
                if not pending:
                    selector.unregister(stream)
                    stream.close()
            else:
                data = os.read(stream.fileno(), 65536)
                captured += len(data)
                if captured > 1024 * 1024:
                    raise RuntimeError("Native oracle output limit exceeded")
                streams[stream].extend(data)
                if not data:
                    selector.unregister(stream)
    status = child.wait()
finally:
    try:
        os.killpg(child.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    selector.close()
if status < 0:
    raise RuntimeError("Native oracle terminated by signal " + str(-status))

result = []
inodes = {}
total = 0


def snapshot(directory=""):
    global total
    for name in sorted(os.listdir(directory or ".")):
        path = os.path.join(directory, name)
        info = os.lstat(path)
        entry = dict(path=path, mode=stat.S_IMODE(info.st_mode) & 0o777,
                     atime=info.st_atime, mtime=info.st_mtime)
        if len(result) >= MAX_ENTRIES:
            raise RuntimeError("Native oracle snapshot entry limit exceeded")
        result.append(entry)
        if stat.S_ISLNK(info.st_mode):
            entry.update(type="symlink", target=os.readlink(path))
        elif stat.S_ISDIR(info.st_mode):
            entry.update(type="directory")
            snapshot(path)
        elif stat.S_ISREG(info.st_mode):
            identity = (info.st_dev, info.st_ino)
            if identity in inodes:
                entry.update(type="hardlink", target=inodes[identity])
            else:
                if info.st_size > MAX_BYTES - total:
                    raise RuntimeError("Native oracle snapshot byte limit exceeded")
                fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
                with os.fdopen(fd, "rb") as source:
                    data = source.read(MAX_BYTES - total + 1)
                total += len(data)
                if total > MAX_BYTES:
                    raise RuntimeError("Native oracle snapshot byte limit exceeded")
                entry.update(type="file", data=base64.b64encode(data).decode())
                inodes[identity] = path
        else:
            raise RuntimeError("Native oracle snapshot contains a special file")


snapshot()
json.dump(dict(status=status, entries=result,
               stdout=base64.b64encode(streams[child.stdout]).decode(),
               stderr=base64.b64encode(streams[child.stderr]).decode()), sys.stdout)
