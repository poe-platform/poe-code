use crate::CancellationToken;
use crate::vfs::fuse::{FuseByteSource, FuseFileSystem};
use crate::vfs::fuse_runtime::run_fuse_future;
use crate::vfs::fuse_wire::{self, Resources};
use std::collections::HashMap;
use std::future::Future;
use std::io::{Read, Write};
use std::pin::Pin;
use std::process::{ChildStdin, Command, Stdio};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll, Waker};
use std::time::{Duration, Instant};

const MAX_FRAME_BYTES: usize = 64 * 1024 * 1024;
const MAX_PENDING: usize = 64;

type Frame = (u8, u32, Vec<u8>);

fn read_frame(reader: &mut impl Read) -> Result<Option<Frame>, String> {
    let mut header = [0u8; 9];
    match reader.read(&mut header[..1]) {
        Ok(0) => return Ok(None),
        Ok(_) => {}
        Err(error) => return Err(format!("Bridge read failed: {error}")),
    }
    reader
        .read_exact(&mut header[1..])
        .map_err(|e| format!("Truncated bridge frame: {e}"))?;
    let length = u32::from_le_bytes(header[..4].try_into().unwrap()) as usize;
    if length > MAX_FRAME_BYTES {
        return Err("Bridge frame exceeds limit".into());
    }
    let mut payload = vec![0; length];
    reader
        .read_exact(&mut payload)
        .map_err(|e| format!("Truncated bridge frame: {e}"))?;
    Ok(Some((
        header[4],
        u32::from_le_bytes(header[5..].try_into().unwrap()),
        payload,
    )))
}

fn write_frame(writer: &mut impl Write, kind: u8, id: u32, payload: &[u8]) -> Result<(), String> {
    if payload.len() > MAX_FRAME_BYTES {
        return Err("Bridge frame exceeds limit".into());
    }
    let mut header = [0u8; 9];
    header[..4].copy_from_slice(&(payload.len() as u32).to_le_bytes());
    header[4] = kind;
    header[5..].copy_from_slice(&id.to_le_bytes());
    writer
        .write_all(&header)
        .and_then(|_| writer.write_all(payload))
        .map_err(|e| format!("Bridge write failed: {e}"))
}

#[derive(Default)]
struct Reply {
    value: Option<Result<Vec<u8>, String>>,
    waker: Option<Waker>,
}

struct Connection {
    writer: Mutex<ChildStdin>,
    requests: Mutex<HashMap<u32, CancellationToken>>,
    replies: Mutex<HashMap<u32, Arc<Mutex<Reply>>>>,
    next: AtomicU32,
    failure: Mutex<Option<String>>,
}

impl Connection {
    fn send(&self, kind: u8, id: u32, payload: &[u8]) -> Result<(), String> {
        write_frame(&mut *self.writer.lock().unwrap(), kind, id, payload)
    }
    #[allow(deprecated, reason = "try_update requires Rust 1.95; MSRV is 1.88")]
    fn next_id(&self) -> Result<u32, String> {
        self.next
            .fetch_update(Ordering::Relaxed, Ordering::Relaxed, |id| id.checked_add(1))
            .map_err(|_| "ENOSPC: bridge source request IDs exhausted".into())
    }
    fn fail(&self, error: String) {
        self.failure.lock().unwrap().get_or_insert(error.clone());
        let tokens: Vec<_> = self.requests.lock().unwrap().values().cloned().collect();
        for token in tokens {
            token.cancel();
        }
        let replies = std::mem::take(&mut *self.replies.lock().unwrap());
        for reply in replies.into_values() {
            let waker = {
                let mut reply = reply.lock().unwrap();
                reply.value = Some(Err(error.clone()));
                reply.waker.take()
            };
            if let Some(waker) = waker {
                waker.wake();
            }
        }
    }
}

struct Source<'a> {
    connection: &'a Connection,
    id: u32,
    pending: Option<(u32, Arc<Mutex<Reply>>)>,
    cancelled: Pin<Box<dyn Future<Output = ()> + Send>>,
    closed: bool,
    closing: bool,
}

impl Source<'_> {
    fn exchange(&mut self, kind: u8, cx: &mut Context<'_>) -> Poll<Result<Vec<u8>, String>> {
        if self.pending.is_none() {
            if let Some(error) = self.connection.failure.lock().unwrap().clone() {
                return Poll::Ready(Err(error));
            }
            let request = match self.connection.next_id() {
                Ok(id) => id,
                Err(e) => return Poll::Ready(Err(e)),
            };
            let reply = Arc::new(Mutex::new(Reply::default()));
            self.connection
                .replies
                .lock()
                .unwrap()
                .insert(request, reply.clone());
            self.pending = Some((request, reply));
            if let Err(error) = self.connection.send(kind, request, &self.id.to_le_bytes()) {
                self.connection.fail(error);
            }
        }
        let (request, reply) = self.pending.as_ref().unwrap();
        let result = {
            let mut reply = reply.lock().unwrap();
            match reply.value.take() {
                Some(value) => Some(value),
                None => {
                    reply.waker = Some(cx.waker().clone());
                    None
                }
            }
        };
        match result {
            Some(value) => {
                self.connection.replies.lock().unwrap().remove(request);
                self.pending = None;
                Poll::Ready(value)
            }
            None => Poll::Pending,
        }
    }
}

impl FuseByteSource for Source<'_> {
    fn poll_next(&mut self, cx: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        if self.closed {
            return Poll::Ready(None);
        }
        if self.cancelled.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Some(Err("ECANCELED: publication cancelled".into())));
        }
        match self.exchange(5, cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(Err(error)) => Poll::Ready(Some(Err(error))),
            Poll::Ready(Ok(bytes)) => match bytes.split_first() {
                Some((0, [])) => {
                    self.closed = true;
                    Poll::Ready(None)
                }
                Some((1, data)) => Poll::Ready(Some(Ok(data.to_vec()))),
                _ => Poll::Ready(Some(Err("EINVAL: malformed bridge source reply".into()))),
            },
        }
    }
    fn poll_close(&mut self, cx: &mut Context<'_>) -> Poll<Result<(), String>> {
        if self.closed {
            return Poll::Ready(Ok(()));
        }
        // A cancelled pull may still have a reply in flight. Its ID must not be
        // mistaken for the close acknowledgement.
        if !self.closing {
            self.closing = true;
            if let Some((request, _)) = self.pending.take() {
                self.connection.replies.lock().unwrap().remove(&request);
            }
        }
        match self.exchange(8, cx) {
            Poll::Pending => Poll::Pending,
            Poll::Ready(result) => {
                self.closed = true;
                Poll::Ready(result.and_then(|bytes| {
                    if bytes == [0] {
                        Ok(())
                    } else {
                        Err("EINVAL: malformed bridge close reply".into())
                    }
                }))
            }
        }
    }
}

impl Drop for Source<'_> {
    fn drop(&mut self) {
        if let Some((request, _)) = self.pending.take() {
            self.connection.replies.lock().unwrap().remove(&request);
        }
        if !self.closed
            && let Ok(id) = self.connection.next_id()
        {
            let _ = self.connection.send(8, id, &self.id.to_le_bytes());
        }
    }
}

pub(super) fn run(
    payload: &[u8],
    fs: &dyn FuseFileSystem,
    timeout_ms: Option<u64>,
    cancel: &CancellationToken,
) -> Result<Vec<u8>, String> {
    let mut child = Command::new("node")
        .arg(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("bridge/runner.mjs"))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn safe-bash TypeScript bridge: {e}"))?;
    let connection = Connection {
        writer: Mutex::new(child.stdin.take().unwrap()),
        requests: Mutex::new(HashMap::new()),
        replies: Mutex::new(HashMap::new()),
        next: AtomicU32::new(1),
        failure: Mutex::new(None),
    };
    let mut stdout = child.stdout.take().unwrap();
    let mut stderr = child.stderr.take().unwrap();
    let child = Mutex::new(child);
    let resources = Mutex::new(Resources::default());
    let deadline = timeout_ms.and_then(|ms| Instant::now().checked_add(Duration::from_millis(ms)));
    let (finished, done) = std::sync::mpsc::channel();
    let result = std::thread::scope(|scope| {
        let watchdog = {
            let connection = &connection;
            let child = &child;
            scope.spawn(move || {
                loop {
                    if cancel.is_cancelled() || deadline.is_some_and(|time| Instant::now() >= time)
                    {
                        connection.fail(
                            if cancel.is_cancelled() {
                                "Execution cancelled"
                            } else {
                                "Command timed out"
                            }
                            .into(),
                        );
                        let _ = child.lock().unwrap().kill();
                        break;
                    }
                    if done.recv_timeout(Duration::from_millis(10))
                        != Err(std::sync::mpsc::RecvTimeoutError::Timeout)
                    {
                        break;
                    }
                }
            })
        };
        let diagnostics = scope.spawn(move || {
            let mut saved = Vec::new();
            let mut bytes = [0u8; 4096];
            while let Ok(count) = stderr.read(&mut bytes) {
                if count == 0 {
                    break;
                }
                let keep = count.min(65536usize.saturating_sub(saved.len()));
                saved.extend_from_slice(&bytes[..keep]);
            }
            saved
        });
        let mut tasks: Vec<std::thread::ScopedJoinHandle<'_, ()>> = Vec::new();
        let result = (|| {
            connection.send(0, 0, payload)?;
            while let Some((kind, id, payload)) = read_frame(&mut stdout)? {
                match kind {
                    1 => {
                        let token = CancellationToken::linked([cancel]);
                        {
                            let mut requests = connection.requests.lock().unwrap();
                            if requests.len() >= MAX_PENDING || requests.contains_key(&id) {
                                return Err("EINVAL: invalid bridge request admission".into());
                            }
                            requests.insert(id, token.clone());
                        }
                        let mut index = 0;
                        while index < tasks.len() {
                            if tasks[index].is_finished() {
                                let _ = tasks.swap_remove(index).join();
                            } else {
                                index += 1;
                            }
                        }
                        let connection = &connection;
                        let resources = &resources;
                        tasks.push(scope.spawn(move || {
                            let reply =
                                fuse_wire::dispatch(fs, resources, &payload, &token, |id| {
                                    Box::new(Source {
                                        connection,
                                        id,
                                        pending: None,
                                        cancelled: Box::pin(token.cancelled()),
                                        closed: false,
                                        closing: false,
                                    })
                                });
                            let sent = match reply {
                                Ok(bytes) => connection.send(2, id, &bytes),
                                Err(error) => connection.send(3, id, error.as_bytes()),
                            };
                            connection.requests.lock().unwrap().remove(&id);
                            if let Err(error) = sent {
                                connection.fail(error);
                            }
                        }));
                    }
                    4 => {
                        let token = connection.requests.lock().unwrap().get(&id).cloned();
                        if let Some(token) = token {
                            token.cancel();
                        }
                    }
                    6 | 7 => {
                        let reply = connection.replies.lock().unwrap().get(&id).cloned();
                        if let Some(reply) = reply {
                            let waker = {
                                let mut reply = reply.lock().unwrap();
                                reply.value = Some(if kind == 6 {
                                    Ok(payload)
                                } else {
                                    Err(String::from_utf8_lossy(&payload).into_owned())
                                });
                                reply.waker.take()
                            };
                            if let Some(waker) = waker {
                                waker.wake();
                            }
                        }
                    }
                    9 => return Ok(payload),
                    10 => return Err(String::from_utf8_lossy(&payload).into_owned()),
                    _ => return Err("EINVAL: unexpected bridge frame".into()),
                }
            }
            Err("TypeScript bridge closed without a result".into())
        })();
        let prior_failure = connection.failure.lock().unwrap().clone();
        connection.fail("Bridge connection closed".into());
        let _ = child.lock().unwrap().kill();
        let _ = finished.send(());
        for task in tasks {
            let _ = task.join();
        }
        let _ = watchdog.join();
        let diagnostics = diagnostics.join().unwrap_or_default();
        let _ = child.lock().unwrap().wait();
        match prior_failure {
            Some(error) => Err(error),
            None => result.map_err(|error| {
                if diagnostics.is_empty() {
                    error
                } else {
                    format!("{error}: {}", String::from_utf8_lossy(&diagnostics))
                }
            }),
        }
    });
    let held = resources.into_inner().unwrap();
    let cleanup = run_fuse_future(held.destroy(fs));
    match result {
        Err(error) => Err(error),
        Ok(value) => cleanup.map(|()| value),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn frames_round_trip_binary_payloads_and_distinct_ids() {
        let mut bytes = Vec::new();
        write_frame(&mut bytes, 1, u32::MAX, &[0, 255, 7]).unwrap();
        write_frame(&mut bytes, 2, 9, &[]).unwrap();
        let mut reader = Cursor::new(bytes);
        assert_eq!(
            read_frame(&mut reader).unwrap(),
            Some((1, u32::MAX, vec![0, 255, 7]))
        );
        assert_eq!(read_frame(&mut reader).unwrap(), Some((2, 9, vec![])));
        assert_eq!(read_frame(&mut reader).unwrap(), None);
    }

    #[test]
    fn malformed_frames_fail_before_allocating_payloads() {
        let mut header = [0u8; 9];
        header[..4].copy_from_slice(&((MAX_FRAME_BYTES + 1) as u32).to_le_bytes());
        assert!(
            read_frame(&mut Cursor::new(header))
                .unwrap_err()
                .contains("limit")
        );
        header[..4].copy_from_slice(&3u32.to_le_bytes());
        assert!(
            read_frame(&mut Cursor::new(header))
                .unwrap_err()
                .contains("Truncated")
        );
        assert!(
            read_frame(&mut Cursor::new([1]))
                .unwrap_err()
                .contains("Truncated")
        );
    }
}
