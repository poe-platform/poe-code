//! Shared native HTTP authority, transfer limits and response ownership.
use crate::vfs::fuse::{FuseByteSource, FuseFuture};
use crate::{CancellationToken, ExecutionBudget};
use std::future::{Future, poll_fn};
use std::pin::pin;
use std::sync::Arc;
use std::task::Poll;

/// The GET subset of the shared HTTP contract. Redirects must remain manual.
/// The host must not use ambient proxy settings, credentials, or host executables.
pub struct HttpRequest<'a> {
    /// The exact URL approved by the authorizer, without rewriting its authority.
    pub url: &'a str,
    pub signal: &'a CancellationToken,
    /// Maximum bytes in each response-body chunk, including transport buffering.
    pub max_buffer_bytes: usize,
    /// Deadline for the entire transfer, including headers, body and cleanup.
    pub timeout_ms: u64,
}

pub struct HttpResponse {
    pub status: u16,
    /// Close is awaited on completion/errors. Drop must also release resources,
    /// including when cancellation or the deadline interrupts a pending close.
    pub body: Box<dyn FuseByteSource>,
}

/// Futures must poll without blocking and own any pending I/O until dropped.
/// No redirects, automatic retries or ambient network access are permitted.
/// WASM embedders must enforce request.timeout_ms in their supplied transport.
pub trait HttpTransport: Send + Sync {
    /// True only when the host guarantees every request uses direct routing.
    /// Unknown routing and transports that require a proxy must return false.
    fn is_direct(&self) -> bool {
        false
    }

    fn get<'a>(&'a self, request: HttpRequest<'a>) -> FuseFuture<'a, HttpResponse>;
}

#[derive(Clone)]
pub struct HttpLimits {
    pub max_download_bytes: usize,
    pub max_buffer_bytes: usize,
    pub max_time_ms: u64,
}

impl Default for HttpLimits {
    fn default() -> Self {
        Self {
            max_download_bytes: 16 * 1024 * 1024,
            max_buffer_bytes: 64 * 1024,
            max_time_ms: 30_000,
        }
    }
}

#[derive(Clone, Default)]
pub struct HttpOptions {
    /// Missing authorization denies every URL, even with an injected transport.
    pub authorize: Option<Arc<dyn Fn(&str) -> bool + Send + Sync>>,
    pub transport: Option<Arc<dyn HttpTransport>>,
    pub limits: HttpLimits,
}

// Deliberately accept only explicit ASCII HTTP(S) URLs. Authorization sees the
// same spelling as the transport; credentials, fragments and URL guessing are
// outside this profile. The transport remains responsible for HTTP parsing.
fn http_url(url: &str) -> bool {
    let Some((scheme, rest)) = url.split_once("://") else {
        return false;
    };
    if !matches!(scheme, "http" | "https")
        || !url.is_ascii()
        || url
            .bytes()
            .any(|b| b <= b' ' || b == 127 || b == b'\\' || b == b'#')
    {
        return false;
    }
    let authority = rest.split(['/', '?']).next().unwrap_or_default();
    if authority.is_empty() || authority.contains(['@', '%']) {
        return false;
    }
    let (host, port) = if let Some(ipv6) = authority.strip_prefix('[') {
        let Some((host, rest)) = ipv6.split_once(']') else {
            return false;
        };
        if host.parse::<std::net::Ipv6Addr>().is_err() {
            return false;
        }
        (
            host,
            if rest.is_empty() {
                None
            } else {
                let Some(port) = rest.strip_prefix(':') else {
                    return false;
                };
                Some(port)
            },
        )
    } else {
        let (host, port) = authority
            .split_once(':')
            .map_or((authority, None), |(h, p)| (h, Some(p)));
        if !host
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'.' | b'-'))
        {
            return false;
        }
        (host, port)
    };
    !host.is_empty()
        && port.is_none_or(|p| {
            !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) && p.parse::<u16>().is_ok()
        })
}

struct Retire(CancellationToken);
impl Drop for Retire {
    fn drop(&mut self) {
        self.0.cancel();
    }
}

pub(crate) fn transfer(
    options: &HttpOptions,
    url: &str,
    require_direct: bool,
    status_error: impl FnOnce(u16) -> Option<(i32, String)>,
    budget: &ExecutionBudget,
    stdout: &mut String,
) -> Result<(), (i32, String)> {
    let failure = |code, message: &str| (code, message.to_owned());
    if !http_url(url) {
        return Err(failure(3, "unsupported or malformed HTTP(S) URL"));
    }
    if options.limits.max_buffer_bytes == 0 || options.limits.max_time_ms == 0 {
        return Err(failure(2, "buffer and time limits must be positive"));
    }
    budget
        .check_cancelled()
        .map_err(|e| (28, budget.record_exceeded(e)))?;
    let Some(transport) = &options.transport else {
        return Err(failure(7, "no HTTP transport supplied"));
    };
    if require_direct && !transport.is_direct() {
        return Err(failure(
            7,
            "HTTP transport does not guarantee direct routing",
        ));
    }
    if !options
        .authorize
        .as_ref()
        .is_some_and(|authorize| authorize(url))
    {
        return Err(failure(7, "URL is not authorized"));
    }
    budget
        .check_cancelled()
        .map_err(|e| (28, budget.record_exceeded(e)))?;
    let memory = budget.alloc_guard.scope();
    memory
        .reserve(options.limits.max_buffer_bytes.saturating_mul(4))
        .map_err(|e| (23, budget.record_exceeded(e)))?;
    let signal = Retire(CancellationToken::linked([&budget.cancel_token]));
    let timeout_ms = options
        .limits
        .max_time_ms
        .min(budget.remaining_timeout_ms().unwrap_or(u64::MAX));
    #[cfg(not(target_arch = "wasm32"))]
    let deadline = std::time::Instant::now()
        .checked_add(std::time::Duration::from_millis(timeout_ms))
        .ok_or_else(|| failure(2, "time limit is too large"))?;
    let request = HttpRequest {
        url,
        signal: &signal.0,
        max_buffer_bytes: options.limits.max_buffer_bytes,
        timeout_ms,
    };
    let check = || {
        budget
            .check_cancelled()
            .and_then(|()| {
                if signal.0.is_cancelled() {
                    Err("Execution aborted: cancelled".into())
                } else {
                    Ok(())
                }
            })
            .map_err(|e| (28, budget.record_exceeded(e)))?;
        #[cfg(not(target_arch = "wasm32"))]
        if std::time::Instant::now() >= deadline {
            return Err(failure(28, "Operation timed out"));
        }
        Ok(())
    };
    let operation = async {
        let mut response = transport.get(request).await.map_err(|e| (7, e))?;
        let result = async {
            check()?;
            if !(200..=599).contains(&response.status) {
                return Err(failure(7, "invalid HTTP status"));
            }
            if let Some(error) = status_error(response.status) {
                return Err(error);
            }
            let mut downloaded = 0usize;
            loop {
                budget
                    .tick_loop()
                    .map_err(|e| (28, budget.record_exceeded(e)))?;
                let Some(chunk) = poll_fn(|cx| response.body.poll_next(cx)).await else {
                    break;
                };
                check()?;
                let chunk = chunk.map_err(|e| (56, e))?;
                if chunk.len() > options.limits.max_buffer_bytes {
                    return Err(failure(63, "response chunk exceeds maxBufferBytes"));
                }
                if chunk.len() > options.limits.max_download_bytes.saturating_sub(downloaded) {
                    return Err(failure(63, "response exceeds maxDownloadBytes"));
                }
                if chunk.len() > budget.remaining_output_bytes().saturating_sub(downloaded) {
                    return Err((
                        23,
                        budget.record_exceeded(crate::ShellLimits::limit_error(
                            "maxOutputBytes",
                            budget.limits.max_output_bytes,
                        )),
                    ));
                }
                downloaded += chunk.len();
                memory
                    .reserve(chunk.len().saturating_mul(3))
                    .map_err(|e| (23, budget.record_exceeded(e)))?;
                stdout
                    .try_reserve_exact(chunk.len().saturating_mul(3))
                    .map_err(|e| (23, e.to_string()))?;
                stdout.push_str(&crate::vfs::bytes_to_stream_string(&chunk));
            }
            Ok(())
        }
        .await;
        let cleanup = poll_fn(|cx| response.body.poll_close(cx))
            .await
            .map_err(|e| (56, e));
        result.and(cleanup)
    };
    let mut operation = pin!(operation);
    let mut cancelled = pin!(signal.0.cancelled());
    let watched = poll_fn(|cx| {
        if let Err(error) = budget.check_cancelled() {
            return Poll::Ready(Err((28, budget.record_exceeded(error))));
        }
        if cancelled.as_mut().poll(cx).is_ready() {
            return Poll::Ready(Err((
                28,
                budget.record_exceeded("Execution aborted: cancelled".into()),
            )));
        }
        let result = operation.as_mut().poll(cx);
        if let Err(error) = check() {
            return Poll::Ready(Err(error));
        }
        result
    });
    #[cfg(not(target_arch = "wasm32"))]
    let result = crate::vfs::fuse_runtime::run_fuse_future_until(watched, deadline)
        .unwrap_or_else(|| Err(failure(28, "Operation timed out")));
    #[cfg(target_arch = "wasm32")]
    let result = crate::vfs::fuse_runtime::run_fuse_future(watched);
    signal.0.cancel();
    budget
        .check_cancelled()
        .map_err(|e| (28, budget.record_exceeded(e)))?;
    result
}
