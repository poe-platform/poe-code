use safe_bash_rust::Shell;

#[test]
fn wget_without_transport_fails_closed_without_bridge() {
    let (mut shell, _) = Shell::with_memory_fs();
    let out = shell
        .exec("wget -q -O - http://127.0.0.1:8080/1024")
        .unwrap();
    assert_eq!(out.exit_code, 4);
    assert!(out.stdout.is_empty());
    assert!(out.stderr.is_empty());
    assert!(!out.used_typescript_bridge);
}

use safe_bash_rust::commands::http::{HttpRequest, HttpResponse, HttpTransport};
use safe_bash_rust::commands::wget::{WgetLimits, WgetOptions, create_wget_command};
use safe_bash_rust::vfs::fuse::{FuseByteSource, FuseFuture};
use safe_bash_rust::vfs::stream_string_to_bytes;
use safe_bash_rust::{CancellationToken, ExecOptions, ShellLimits};
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};

const URL: &str = "http://127.0.0.1:8080/1024";
const RECORDED: &[u8] = include_bytes!("fixtures/wget/get-1024.bin");

#[derive(Default)]
struct Observed {
    events: Vec<String>,
    signal: Option<CancellationToken>,
}

#[derive(Default)]
struct Transport {
    observed: Arc<Mutex<Observed>>,
    direct: bool,
    size: usize,
    status: u16,
    fail: bool,
    read_error: bool,
    pending_headers: bool,
    pending_body: bool,
    cancel: Option<CancellationToken>,
    oversized: bool,
}

struct RequestOwner(Arc<Mutex<Observed>>);
impl Drop for RequestOwner {
    fn drop(&mut self) {
        self.0.lock().unwrap().events.push("request dropped".into());
    }
}

impl HttpTransport for Transport {
    fn is_direct(&self) -> bool {
        self.direct
    }

    fn get<'a>(&'a self, request: HttpRequest<'a>) -> FuseFuture<'a, HttpResponse> {
        let mut state = self.observed.lock().unwrap();
        state.events.push(format!("GET {}", request.url));
        state.signal = Some(request.signal.clone());
        drop(state);
        assert!(request.timeout_ms > 0);
        assert!(request.max_buffer_bytes <= 8192);
        Box::pin(async move {
            let _owner = RequestOwner(self.observed.clone());
            if self.pending_headers {
                if let Some(cancel) = &self.cancel {
                    cancel.cancel();
                }
                std::future::pending::<()>().await;
            }
            if self.fail {
                return Err("fixture connection failure".into());
            }
            Ok(HttpResponse {
                status: if self.status == 0 { 200 } else { self.status },
                body: Box::new(Body {
                    observed: self.observed.clone(),
                    size: self.size,
                    position: 0,
                    chunk: if self.oversized {
                        request.max_buffer_bytes + 1
                    } else {
                        4096.min(request.max_buffer_bytes)
                    },
                    read_error: self.read_error,
                    pending: self.pending_body,
                    cancel: self.cancel.clone(),
                }),
            })
        })
    }
}

struct Body {
    observed: Arc<Mutex<Observed>>,
    size: usize,
    position: usize,
    chunk: usize,
    read_error: bool,
    pending: bool,
    cancel: Option<CancellationToken>,
}
impl Drop for Body {
    fn drop(&mut self) {
        self.observed
            .lock()
            .unwrap()
            .events
            .push("body dropped".into());
    }
}
impl FuseByteSource for Body {
    fn poll_next(&mut self, _: &mut Context<'_>) -> Poll<Option<Result<Vec<u8>, String>>> {
        if self.pending {
            if let Some(cancel) = &self.cancel {
                cancel.cancel();
            }
            return Poll::Pending;
        }
        if self.read_error {
            return Poll::Ready(Some(Err("fixture body failure".into())));
        }
        if self.position == self.size {
            return Poll::Ready(None);
        }
        let end = self.size.min(self.position + self.chunk);
        let bytes = (self.position..end)
            .map(|i| RECORDED[i % RECORDED.len()])
            .collect();
        self.position = end;
        Poll::Ready(Some(Ok(bytes)))
    }
    fn poll_close(&mut self, _: &mut Context<'_>) -> Poll<Result<(), String>> {
        self.observed.lock().unwrap().events.push("closed".into());
        Poll::Ready(Ok(()))
    }
}

fn setup(transport: Transport) -> (Shell, Arc<Mutex<Observed>>) {
    let observed = transport.observed.clone();
    let authorize = observed.clone();
    let (mut shell, _) = Shell::with_memory_fs();
    shell.register_command(
        "wget",
        create_wget_command(WgetOptions {
            authorize: Some(Arc::new(move |url| {
                authorize
                    .lock()
                    .unwrap()
                    .events
                    .push(format!("authorize {url}"));
                url == URL
            })),
            transport: Some(Arc::new(transport)),
            limits: WgetLimits {
                max_download_bytes: 4 * 1024 * 1024,
                max_buffer_bytes: 8192,
                max_time_ms: 1000,
            },
        }),
    );
    (shell, observed)
}

#[test]
fn authorized_native_get_matches_recorded_binary_outputs_without_bridge() {
    for size in [1024, 262_144, 4_194_304] {
        let (mut shell, observed) = setup(Transport {
            size,
            ..Default::default()
        });
        let out = shell.exec(&format!("wget -q -O - {URL}")).unwrap();
        assert_eq!(out.exit_code, 0, "{}", out.stderr);
        assert_eq!(out.stderr, "");
        assert_eq!(
            stream_string_to_bytes(&out.stdout),
            RECORDED.repeat(size / RECORDED.len())
        );
        assert!(!out.used_typescript_bridge);
        let state = observed.lock().unwrap();
        assert_eq!(
            &state.events[..2],
            [format!("authorize {URL}"), format!("GET {URL}")]
        );
        assert!(
            state
                .events
                .ends_with(&["closed".into(), "body dropped".into()])
        );
        assert!(state.signal.as_ref().unwrap().is_cancelled());
    }
}

#[test]
fn no_proxy_preserves_authorized_binary_stdout() {
    let (mut shell, observed) = setup(Transport {
        direct: true,
        size: 1024,
        ..Default::default()
    });
    let out = shell
        .exec(&format!("wget -q --no-proxy -O - {URL}"))
        .unwrap();
    assert_eq!(out.exit_code, 0, "{}", out.stderr);
    assert!(out.stderr.is_empty());
    assert_eq!(stream_string_to_bytes(&out.stdout), RECORDED);
    assert!(!out.used_typescript_bridge);
    assert_eq!(
        &observed.lock().unwrap().events[..2],
        [format!("authorize {URL}"), format!("GET {URL}")]
    );
}

#[test]
fn no_proxy_refuses_unknown_and_proxy_required_transports_before_get() {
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
            "wget",
            create_wget_command(WgetOptions {
                transport: Some(transport),
                authorize: Some(Arc::new(|url| url == URL)),
                ..Default::default()
            }),
        );
        for quiet in ["", "-q"] {
            let out = shell
                .exec(&format!("wget {quiet} --no-proxy -O - {URL}"))
                .unwrap();
            assert_eq!(out.exit_code, 4);
            assert!(out.stdout.is_empty());
            assert!(!out.used_typescript_bridge);
            if quiet.is_empty() {
                assert!(out.stderr.contains("does not guarantee direct routing"));
            } else {
                assert!(out.stderr.is_empty());
            }
        }
    }
    assert!(proxy.observed.lock().unwrap().events.is_empty());
}

#[test]
fn denied_and_malformed_urls_never_reach_transport() {
    for proxy in ["", "--no-proxy"] {
        let (mut shell, observed) = setup(Transport {
            direct: true,
            ..Default::default()
        });
        for url in [
            "https://denied.example/",
            "file:///etc/passwd",
            "http://user@127.0.0.1/",
            "http://host\\evil/",
        ] {
            let out = shell
                .exec(&format!("wget {proxy} -q -O - '{url}'"))
                .unwrap();
            assert_ne!(out.exit_code, 0);
            assert!(out.stdout.is_empty());
            assert!(!out.used_typescript_bridge);
        }
        assert!(
            observed
                .lock()
                .unwrap()
                .events
                .iter()
                .all(|event| event.starts_with("authorize "))
        );
        let transport = Arc::new(Transport {
            direct: true,
            ..Default::default()
        });
        let observed = transport.observed.clone();
        shell.register_command(
            "wget",
            create_wget_command(WgetOptions {
                transport: Some(transport),
                ..Default::default()
            }),
        );
        assert_eq!(
            shell
                .exec(&format!("wget {proxy} -q -O - {URL}"))
                .unwrap()
                .exit_code,
            4
        );
        assert!(observed.lock().unwrap().events.is_empty());
    }
}

#[test]
fn server_and_transport_errors_keep_wget_status_and_quiet_behavior() {
    for proxy in ["", "--no-proxy"] {
        for (transport, code, closed) in [
            (
                Transport {
                    direct: true,
                    status: 404,
                    size: 1024,
                    ..Default::default()
                },
                8,
                true,
            ),
            (
                Transport {
                    direct: true,
                    status: 503,
                    size: 1024,
                    ..Default::default()
                },
                8,
                true,
            ),
            (
                Transport {
                    direct: true,
                    status: 302,
                    size: 1024,
                    ..Default::default()
                },
                8,
                true,
            ),
            (
                Transport {
                    direct: true,
                    fail: true,
                    ..Default::default()
                },
                4,
                false,
            ),
            (
                Transport {
                    direct: true,
                    read_error: true,
                    ..Default::default()
                },
                4,
                true,
            ),
        ] {
            let (mut shell, observed) = setup(transport);
            let out = shell.exec(&format!("wget {proxy} -q -O - {URL}")).unwrap();
            assert_eq!(out.exit_code, code);
            assert!(out.stdout.is_empty());
            assert!(out.stderr.is_empty());
            assert!(!out.used_typescript_bridge);
            assert_eq!(
                observed.lock().unwrap().events.contains(&"closed".into()),
                closed
            );
            let out = shell.exec(&format!("wget {proxy} -O - {URL}")).unwrap();
            assert_eq!(out.exit_code, code);
            assert!(out.stderr.starts_with("wget: "));
        }
    }
}

#[test]
fn command_and_shell_limits_stop_the_response_and_close_it() {
    for proxy in ["", "--no-proxy"] {
        for (size, maximum, oversized) in [(1025, 1024, false), (8193, 16384, true)] {
            let transport = Transport {
                direct: true,
                size,
                oversized,
                ..Default::default()
            };
            let observed = transport.observed.clone();
            let (mut shell, _) = Shell::with_memory_fs();
            shell.register_command(
                "wget",
                create_wget_command(WgetOptions {
                    transport: Some(Arc::new(transport)),
                    authorize: Some(Arc::new(|url| url == URL)),
                    limits: WgetLimits {
                        max_download_bytes: maximum,
                        max_buffer_bytes: 8192,
                        max_time_ms: 1000,
                    },
                }),
            );
            let out = shell.exec(&format!("wget {proxy} -q -O - {URL}")).unwrap();
            assert_eq!(out.exit_code, 4);
            assert!(stream_string_to_bytes(&out.stdout).len() <= maximum);
            assert!(observed.lock().unwrap().events.contains(&"closed".into()));
        }
        for limits in [
            ShellLimits {
                max_output_bytes: 1023,
                ..Default::default()
            },
            ShellLimits {
                max_memory_bytes: 8,
                ..Default::default()
            },
            ShellLimits {
                max_loop_iterations: 0,
                ..Default::default()
            },
        ] {
            let (mut shell, observed) = setup(Transport {
                direct: true,
                size: 1024,
                ..Default::default()
            });
            shell.set_limits(limits);
            assert!(
                shell
                    .exec(&format!("wget {proxy} -q -O - {URL}; echo survived"))
                    .is_err()
            );
            let state = observed.lock().unwrap();
            if state.signal.is_some() {
                assert!(state.events.contains(&"body dropped".into()));
            }
        }
    }
}

#[test]
fn cancellation_drops_pending_headers_and_body_without_cancelling_the_shell() {
    for proxy in ["", "--no-proxy"] {
        for headers in [true, false] {
            let cancel = CancellationToken::new();
            let (mut shell, observed) = setup(Transport {
                direct: true,
                pending_headers: headers,
                pending_body: !headers,
                cancel: Some(cancel.clone()),
                ..Default::default()
            });
            let error = shell
                .exec_cancellable(
                    &format!("wget {proxy} -q -O - {URL}"),
                    ExecOptions::default(),
                    cancel,
                )
                .unwrap_err();
            assert!(error.contains("cancelled"), "{error}");
            let state = observed.lock().unwrap();
            assert!(state.events.contains(&if headers {
                "request dropped".into()
            } else {
                "body dropped".into()
            }));
            assert!(state.signal.as_ref().unwrap().is_cancelled());
            drop(state);
            assert_eq!(shell.exec("echo reusable").unwrap().stdout, "reusable\n");
        }
    }
}

#[test]
fn native_deadline_drops_a_transport_that_never_wakes() {
    let transport = Transport {
        pending_headers: true,
        ..Default::default()
    };
    let observed = transport.observed.clone();
    let (mut shell, _) = Shell::with_memory_fs();
    shell.register_command(
        "wget",
        create_wget_command(WgetOptions {
            transport: Some(Arc::new(transport)),
            authorize: Some(Arc::new(|_| true)),
            limits: WgetLimits {
                max_time_ms: 1,
                max_buffer_bytes: 8192,
                ..Default::default()
            },
        }),
    );
    let out = shell.exec(&format!("wget -q -O - {URL}")).unwrap();
    assert_eq!(out.exit_code, 4);
    assert!(out.stdout.is_empty());
    let state = observed.lock().unwrap();
    assert!(state.events.contains(&"request dropped".into()));
    assert!(state.signal.as_ref().unwrap().is_cancelled());
}

#[test]
fn unsupported_arguments_fail_before_transport_and_long_stdout_options_work() {
    let (mut shell, observed) = setup(Transport {
        size: 1024,
        ..Default::default()
    });
    for options in ["--post-data=x -O -", "-O file", "-q", "-O"] {
        assert_eq!(
            shell
                .exec(&format!("wget {options} {URL}"))
                .unwrap()
                .exit_code,
            2
        );
    }
    assert!(observed.lock().unwrap().events.is_empty());
    let out = shell
        .exec(&format!(
            "wget --quiet --output-document=- -- {URL} | wc -c"
        ))
        .unwrap();
    assert_eq!(out.exit_code, 0);
    assert_eq!(out.stdout.trim(), "1024");
    assert!(!out.used_typescript_bridge);
}
