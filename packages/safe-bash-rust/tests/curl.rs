use safe_bash_rust::Shell;

#[test]
fn curl_without_transport_is_denied_without_bridge() {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell.exec("curl -fsS http://127.0.0.1:8080/1024").unwrap();
    assert_eq!(out.exit_code, 7);
    assert!(out.stderr.contains("transport"), "{}", out.stderr);
    assert!(out.stdout.is_empty());
    assert!(!out.used_typescript_bridge);
}

use safe_bash_rust::commands::curl::{
    CurlLimits, CurlOptions, HttpRequest, HttpResponse, HttpTransport, create_curl_command,
};
use safe_bash_rust::vfs::fuse::{FuseByteSource, FuseFuture};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

#[derive(Default)]
struct Observed {
    events: Vec<String>,
    signal: Option<CancellationToken>,
    request_dropped: bool,
    body_dropped: bool,
    closed: bool,
}

#[derive(Default)]
struct Transport {
    state: Arc<Mutex<Observed>>,
    direct: bool,
    status: u16,
    size: usize,
    chunk_size: usize,
    connect_error: bool,
    read_error: bool,
    pending_headers: bool,
    pending_body: bool,
    pending_close: bool,
    cancel_headers: bool,
    cancel_body: bool,
    cancel_close: bool,
    oversized_chunk: bool,
}

struct PendingRequest(Arc<Mutex<Observed>>);
impl Drop for PendingRequest {
    fn drop(&mut self) {
        self.0.lock().unwrap().request_dropped = true;
    }
}

impl HttpTransport for Transport {
    fn is_direct(&self) -> bool {
        self.direct
    }

    fn get<'a>(&'a self, request: HttpRequest<'a>) -> FuseFuture<'a, HttpResponse> {
        let mut state = self.state.lock().unwrap();
        state.events.push(format!("get:{}", request.url));
        state.signal = Some(request.signal.clone());
        assert!(request.timeout_ms > 0);
        drop(state);
        Box::pin(async move {
            if self.cancel_headers {
                request.signal.cancel();
            }
            if self.pending_headers {
                let _pending = PendingRequest(self.state.clone());
                std::future::pending::<()>().await;
            }
            if self.connect_error {
                return Err("connection failed".into());
            }
            Ok(HttpResponse {
                status: if self.status == 0 { 200 } else { self.status },
                body: Box::new(Body {
                    state: self.state.clone(),
                    signal: request.signal.clone(),
                    size: self.size,
                    offset: 0,
                    chunk_size: if self.oversized_chunk {
                        request.max_buffer_bytes + 1
                    } else {
                        self.chunk_size.max(1).min(request.max_buffer_bytes)
                    },
                    read_error: self.read_error,
                    pending: self.pending_body,
                    pending_close: self.pending_close,
                    cancel: self.cancel_body,
                    cancel_close: self.cancel_close,
                }),
            })
        })
    }
}

struct Body {
    state: Arc<Mutex<Observed>>,
    signal: CancellationToken,
    size: usize,
    offset: usize,
    chunk_size: usize,
    read_error: bool,
    pending: bool,
    pending_close: bool,
    cancel: bool,
    cancel_close: bool,
}
impl FuseByteSource for Body {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        self.state.lock().unwrap().events.push("read".into());
        if self.cancel {
            self.signal.cancel();
        }
        if self.pending {
            return Poll::Pending;
        }
        if self.read_error && self.offset > 0 {
            return Poll::Ready(Some(Err("receive failed".into())));
        }
        if self.offset == self.size {
            return Poll::Ready(None);
        }
        let end = self.offset.saturating_add(self.chunk_size).min(self.size);
        let bytes = (self.offset..end).map(|i| (i % 256) as u8).collect();
        self.offset = end;
        Poll::Ready(Some(Ok(bytes)))
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        let mut state = self.state.lock().unwrap();
        state.events.push("close".into());
        if self.cancel_close {
            self.signal.cancel();
        }
        if self.pending_close {
            return Poll::Pending;
        }
        state.closed = true;
        Poll::Ready(Ok(()))
    }
}
impl Drop for Body {
    fn drop(&mut self) {
        self.state.lock().unwrap().body_dropped = true;
    }
}

fn configured(transport: Transport, limits: CurlLimits) -> (Shell, Arc<Mutex<Observed>>) {
    let state = transport.state.clone();
    let authorize_state = state.clone();
    let (mut shell, _) = Shell::with_memory_fs();
    shell.register_command(
        "curl",
        create_curl_command(CurlOptions {
            authorize: Some(Arc::new(move |url| {
                authorize_state
                    .lock()
                    .unwrap()
                    .events
                    .push(format!("authorize:{url}"));
                url.starts_with("http://127.0.0.1:8080/")
            })),
            transport: Some(Arc::new(transport)),
            limits,
        }),
    );
    (shell, state)
}

#[test]
fn native_only_binary_get_and_http_error_match_recorded_curl() {
    use mcp_protocol_rust::json::{self, Value};
    let fixture =
        json::parse(include_bytes!("fixtures/curl-get.json"), Default::default()).unwrap();
    let Value::Array(cases) = fixture.get("cases").unwrap() else {
        panic!("fixture cases")
    };
    let number = |value: &Value| {
        let Value::Number(n) = value else {
            panic!("number")
        };
        *n as usize
    };
    let text = |value: &Value| {
        let Value::String(s) = value else {
            panic!("text")
        };
        String::from_utf16(s).unwrap()
    };
    for proxy in ["", "--noproxy '*'", "--noproxy='*'"] {
        for case in cases {
            let size = number(case.get("stdoutBytes").unwrap());
            let (mut shell, state) = configured(
                Transport {
                    direct: true,
                    size: size.max(10),
                    chunk_size: 16381,
                    status: number(case.get("responseStatus").unwrap()) as u16,
                    ..Default::default()
                },
                CurlLimits::default(),
            );
            let out = shell
                .exec(&format!(
                    "curl {proxy} -fsS http://127.0.0.1:8080{}",
                    text(case.get("path").unwrap())
                ))
                .unwrap();
            assert_eq!(
                out.exit_code as usize,
                number(case.get("exitCode").unwrap())
            );
            assert_eq!(out.stderr, text(case.get("stderr").unwrap()));
            let bytes = stream_string_to_bytes(&out.stdout);
            assert_eq!(bytes.len(), size);
            let hash = safe_bash_checksum_engine::sha256_bytes(&bytes)
                .iter()
                .map(|byte| format!("{byte:02x}"))
                .collect::<String>();
            assert_eq!(hash, text(case.get("stdoutSha256").unwrap()));
            assert!(bytes.iter().enumerate().all(|(i, b)| *b == (i % 256) as u8));
            assert!(!out.used_typescript_bridge);
            let state = state.lock().unwrap();
            assert!(state.events[0].starts_with("authorize:"));
            assert!(state.events[1].starts_with("get:"));
            assert!(state.closed && state.body_dropped);
            assert!(state.signal.as_ref().unwrap().is_cancelled());
            if out.exit_code == 22 {
                assert!(!state.events.iter().any(|e| e == "read"));
            }
        }
    }
}

#[test]
fn policy_and_unsupported_inputs_never_reach_transport() {
    let (mut shell, state) = configured(Transport::default(), CurlLimits::default());
    for (command, code) in [
        ("curl -fsS http://denied.test/", 7),
        ("curl -fsS file:///secret", 3),
        ("curl -fsS 'http://127.0.0.1:8080@other.test/'", 3),
        ("curl -fsS 'http://127.0.0.1:8080\\@other.test/'", 3),
        ("curl -fsS 'http://[::1]evil/'", 3),
        ("curl -fsS 'http://host:65536/'", 3),
        ("curl -fsS 'http://%31%32%37.0.0.1/'", 3),
        ("curl -L http://127.0.0.1:8080/", 2),
        ("curl -d value http://127.0.0.1:8080/", 2),
        ("curl http://127.0.0.1:8080/ http://other.test/", 2),
    ] {
        let out = shell.exec(command).unwrap();
        assert_eq!(out.exit_code, code, "{command}: {}", out.stderr);
        assert!(out.stdout.is_empty());
        assert!(!out.used_typescript_bridge);
    }
    assert_eq!(
        state.lock().unwrap().events,
        ["authorize:http://denied.test/"]
    );
    let transport = Transport::default();
    let state = transport.state.clone();
    shell.register_command(
        "curl",
        create_curl_command(CurlOptions {
            transport: Some(Arc::new(transport)),
            ..Default::default()
        }),
    );
    assert_eq!(
        shell
            .exec("curl -sS http://127.0.0.1:8080/")
            .unwrap()
            .exit_code,
        7
    );
    assert!(state.lock().unwrap().events.is_empty());
}

#[test]
fn status_and_transport_errors_preserve_curl_exit_and_silent_behavior() {
    for (flags, status, connect, read, code, stderr, bytes) in [
        (
            "-fsS",
            500,
            false,
            false,
            22,
            "curl: (22) The requested URL returned error: 500\n",
            0,
        ),
        ("-fs", 404, false, false, 22, "", 0),
        ("-sS", 404, false, false, 0, "", 10),
        ("-fsS", 302, false, false, 0, "", 10),
        (
            "-sS",
            200,
            true,
            false,
            7,
            "curl: (7) connection failed\n",
            0,
        ),
        ("-s", 200, true, false, 7, "", 0),
        (
            "-sS",
            200,
            false,
            true,
            56,
            "curl: (56) receive failed\n",
            4,
        ),
    ] {
        let (mut shell, state) = configured(
            Transport {
                size: 10,
                chunk_size: 4,
                status,
                connect_error: connect,
                read_error: read,
                ..Default::default()
            },
            CurlLimits::default(),
        );
        let out = shell
            .exec(&format!("curl {flags} http://127.0.0.1:8080/"))
            .unwrap();
        assert_eq!(
            (
                out.exit_code,
                out.stderr.as_str(),
                stream_string_to_bytes(&out.stdout).len()
            ),
            (code, stderr, bytes)
        );
        let state = state.lock().unwrap();
        assert_eq!(
            state
                .events
                .iter()
                .filter(|e| e.starts_with("get:"))
                .count(),
            1
        );
        assert!(connect || state.closed && state.body_dropped);
    }
}

#[test]
fn transfer_buffer_memory_and_output_limits_release_the_response() {
    for proxy in ["", "--noproxy '*'", "--noproxy='*'"] {
        for (download, buffer, output, memory, oversized, expected) in [
            (8, 4, 1024, 1024, false, "maxDownloadBytes"),
            (10, 4, 1024, 1024, false, ""),
            (10, 4, 1024, 1024, true, "maxBufferBytes"),
            (10, 4, 9, 1024, false, "maxOutputBytes"),
            (10, 4, 1024, 20, false, "Memory budget exceeded"),
        ] {
            let (mut shell, state) = configured(
                Transport {
                    direct: true,
                    size: 10,
                    chunk_size: 4,
                    oversized_chunk: oversized,
                    ..Default::default()
                },
                CurlLimits {
                    max_download_bytes: download,
                    max_buffer_bytes: buffer,
                    ..Default::default()
                },
            );
            shell.set_limits(ShellLimits {
                max_output_bytes: output,
                max_memory_bytes: memory,
                ..Default::default()
            });
            let result = shell.exec(&format!("curl {proxy} -sS http://127.0.0.1:8080/"));
            match result {
                Ok(out) => {
                    assert!(out.stderr.contains(expected), "{}", out.stderr);
                    assert_eq!(out.exit_code, if expected.is_empty() { 0 } else { 63 });
                }
                Err(error) => assert!(error.contains(expected), "{error}"),
            }
            let state = state.lock().unwrap();
            assert!(state.closed && state.body_dropped);
            assert!(state.signal.as_ref().unwrap().is_cancelled());
        }
    }
}

#[test]
fn cancellation_at_headers_body_and_cleanup_retires_pending_owners() {
    for proxy in ["", "--noproxy '*'", "--noproxy='*'"] {
        for stage in ["headers", "body", "close"] {
            let (mut shell, state) = configured(
                Transport {
                    direct: true,
                    pending_headers: stage == "headers",
                    cancel_headers: stage == "headers",
                    pending_body: stage == "body",
                    cancel_body: stage == "body",
                    pending_close: stage == "close",
                    cancel_close: stage == "close",
                    ..Default::default()
                },
                CurlLimits::default(),
            );
            let error = shell
                .exec(&format!("curl {proxy} -fsS http://127.0.0.1:8080/"))
                .unwrap_err();
            assert!(error.contains("cancelled"), "{error}");
            let state = state.lock().unwrap();
            assert!(if stage == "headers" {
                state.request_dropped
            } else {
                state.body_dropped
            });
            assert!(state.signal.as_ref().unwrap().is_cancelled());
        }
    }
}

#[test]
fn never_waking_transports_obey_transfer_and_shell_deadlines() {
    for stage in ["headers", "body", "close"] {
        for shell_deadline in [false, true] {
            let (mut shell, state) = configured(
                Transport {
                    pending_headers: stage == "headers",
                    pending_body: stage == "body",
                    pending_close: stage == "close",
                    ..Default::default()
                },
                CurlLimits {
                    max_time_ms: if shell_deadline { 30_000 } else { 5 },
                    ..Default::default()
                },
            );
            let result = shell.exec_with_options(
                "curl -fsS http://127.0.0.1:8080/",
                ExecOptions {
                    timeout_ms: shell_deadline.then_some(5),
                    ..Default::default()
                },
            );
            if shell_deadline {
                assert!(result.unwrap_err().contains("timed out"));
            } else {
                assert_eq!(result.unwrap().exit_code, 28);
            }
            let state = state.lock().unwrap();
            assert!(if stage == "headers" {
                state.request_dropped
            } else {
                state.body_dropped
            });
            assert!(state.signal.as_ref().unwrap().is_cancelled());
        }
    }
}

#[test]
fn native_output_composes_with_virtual_redirection_and_pipelines() {
    let (mut shell, _) = configured(
        Transport {
            size: 1024,
            chunk_size: 101,
            ..Default::default()
        },
        CurlLimits::default(),
    );
    let out = shell
        .exec("curl -fsS http://127.0.0.1:8080/ > bytes; cat bytes | wc -c")
        .unwrap();
    assert_eq!(out.stdout, "1024\n");
    assert_eq!(out.exit_code, 0);
    assert!(out.stderr.is_empty());
    assert!(!out.used_typescript_bridge);
    let token = CancellationToken::new();
    token.cancel();
    assert!(
        shell
            .exec_cancellable(
                "curl -fsS http://127.0.0.1:8080/",
                ExecOptions::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
}

#[test]
fn cancellation_from_a_ready_host_poll_stops_before_accepting_body_bytes() {
    for headers in [true, false] {
        let (mut shell, state) = configured(
            Transport {
                size: 1024,
                chunk_size: 4,
                cancel_headers: headers,
                cancel_body: !headers,
                ..Default::default()
            },
            CurlLimits::default(),
        );
        assert!(
            shell
                .exec("curl -fsS http://127.0.0.1:8080/")
                .unwrap_err()
                .contains("cancelled")
        );
        let state = state.lock().unwrap();
        assert!(state.body_dropped);
        assert_eq!(
            state.events.iter().filter(|event| *event == "read").count(),
            usize::from(!headers)
        );
    }
}

#[test]
fn authorization_cancellation_stops_before_transport_creation() {
    let transport = Transport::default();
    let state = transport.state.clone();
    let token = CancellationToken::new();
    let cancel = token.clone();
    let (mut shell, _) = Shell::with_memory_fs();
    shell.register_command(
        "curl",
        create_curl_command(CurlOptions {
            authorize: Some(Arc::new(move |_| {
                cancel.cancel();
                true
            })),
            transport: Some(Arc::new(transport)),
            ..Default::default()
        }),
    );
    assert!(
        shell
            .exec_cancellable(
                "curl -fsS http://127.0.0.1:8080/",
                ExecOptions::default(),
                token
            )
            .unwrap_err()
            .contains("cancelled")
    );
    assert!(state.lock().unwrap().events.is_empty());
}

#[test]
fn transfer_cancellation_does_not_cancel_the_shell_or_another_invocation() {
    let (mut shell, state) = configured(
        Transport {
            size: 16,
            chunk_size: 4,
            ..Default::default()
        },
        CurlLimits::default(),
    );
    let token = CancellationToken::new();
    let out = shell
        .exec_cancellable(
            "curl -fsS http://127.0.0.1:8080/; curl -fsS http://127.0.0.1:8080/; printf done",
            ExecOptions::default(),
            token.clone(),
        )
        .unwrap();
    assert_eq!(out.exit_code, 0);
    assert!(!token.is_cancelled());
    assert!(out.stdout.ends_with("done"));
    assert_eq!(
        state
            .lock()
            .unwrap()
            .events
            .iter()
            .filter(|event| event.starts_with("get:"))
            .count(),
        2
    );
}

#[test]
fn always_ready_body_polls_cannot_starve_the_transfer_deadline() {
    let (mut shell, state) = configured(
        Transport {
            size: 100_001,
            chunk_size: 1,
            ..Default::default()
        },
        CurlLimits {
            max_time_ms: 1,
            max_buffer_bytes: 1,
            ..Default::default()
        },
    );
    let out = shell.exec("curl -fsS http://127.0.0.1:8080/").unwrap();
    assert_eq!(out.exit_code, 28);
    assert!(state.lock().unwrap().body_dropped);
}

#[test]
fn noproxy_refuses_unknown_and_proxy_required_routing_before_get() {
    struct UnknownTransport;
    impl HttpTransport for UnknownTransport {
        fn get<'a>(&'a self, _: HttpRequest<'a>) -> FuseFuture<'a, HttpResponse> {
            panic!("unknown routing must not reach the transport");
        }
    }

    let proxy = Arc::new(Transport::default());
    let transports: [Arc<dyn HttpTransport>; 2] = [Arc::new(UnknownTransport), proxy.clone()];
    for transport in transports {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.register_command(
            "curl",
            create_curl_command(CurlOptions {
                transport: Some(transport),
                authorize: Some(Arc::new(|url| url == "http://127.0.0.1:8080/")),
                ..Default::default()
            }),
        );
        for option in ["--noproxy '*'", "--noproxy='*'"] {
            for flags in ["-fsS", "-fs"] {
                let out = shell
                    .exec(&format!("curl {flags} {option} http://127.0.0.1:8080/"))
                    .unwrap();
                assert_eq!(out.exit_code, 7, "{}", out.stderr);
                assert!(out.stdout.is_empty());
                assert!(!out.used_typescript_bridge);
                if flags == "-fsS" {
                    assert!(out.stderr.contains("does not guarantee direct routing"));
                } else {
                    assert!(out.stderr.is_empty());
                }
            }
        }
    }
    assert!(proxy.state.lock().unwrap().events.is_empty());
}

#[test]
fn noproxy_still_requires_url_authorization() {
    let (mut shell, state) = configured(
        Transport {
            direct: true,
            ..Default::default()
        },
        CurlLimits::default(),
    );
    for option in ["--noproxy '*'", "--noproxy='*'"] {
        let out = shell
            .exec(&format!("curl -fsS {option} http://denied.test/"))
            .unwrap();
        assert_eq!(out.exit_code, 7);
        assert!(out.stderr.contains("not authorized"));
        assert!(out.stdout.is_empty());
        assert!(!out.used_typescript_bridge);
    }
    assert_eq!(
        state.lock().unwrap().events,
        [
            "authorize:http://denied.test/",
            "authorize:http://denied.test/"
        ]
    );

    let transport = Arc::new(Transport {
        direct: true,
        ..Default::default()
    });
    shell.register_command(
        "curl",
        create_curl_command(CurlOptions {
            transport: Some(transport.clone()),
            ..Default::default()
        }),
    );
    let out = shell
        .exec("curl -fsS --noproxy '*' http://127.0.0.1:8080/")
        .unwrap();
    assert_eq!(out.exit_code, 7);
    assert!(out.stderr.contains("not authorized"));
    assert!(out.stdout.is_empty());
    assert!(transport.state.lock().unwrap().events.is_empty());
}

#[test]
fn noproxy_missing_and_unsupported_operands_fail_before_transport() {
    let (mut shell, state) = configured(
        Transport {
            direct: true,
            ..Default::default()
        },
        CurlLimits::default(),
    );
    for (args, message) in [
        ("http://127.0.0.1:8080/ --noproxy", "requires an argument"),
        ("--noproxy= http://127.0.0.1:8080/", "only --noproxy '*'"),
        ("--noproxy '' http://127.0.0.1:8080/", "only --noproxy '*'"),
        (
            "--noproxy localhost http://127.0.0.1:8080/",
            "only --noproxy '*'",
        ),
        (
            "--noproxy=localhost http://127.0.0.1:8080/",
            "only --noproxy '*'",
        ),
        (
            "--noproxy '*.test' http://127.0.0.1:8080/",
            "only --noproxy '*'",
        ),
        ("-- http://127.0.0.1:8080/ --noproxy=*", "one HTTP(S) URL"),
    ] {
        let out = shell.exec(&format!("curl -fsS {args}")).unwrap();
        assert_eq!(out.exit_code, 2);
        assert!(out.stderr.contains(message), "{}", out.stderr);
        assert!(out.stdout.is_empty());
        assert!(!out.used_typescript_bridge);
    }
    assert!(state.lock().unwrap().events.is_empty());
}
