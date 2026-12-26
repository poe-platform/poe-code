//! A GET/stdout profile over the explicitly supplied native HTTP capability.
pub use super::http::{
    HttpLimits as CurlLimits, HttpOptions as CurlOptions, HttpRequest, HttpResponse, HttpTransport,
};
use crate::{CommandResult, RustCommand};
use std::sync::Arc;

#[derive(Default)]
struct Input<'a> {
    url: &'a str,
    fail: bool,
    silent: bool,
    show_error: bool,
    require_direct: bool,
}

fn parse(args: &[String]) -> Result<Input<'_>, &'static str> {
    let mut input = Input::default();
    let mut options = true;
    let mut args = args.iter();
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--" if options => options = false,
            "--fail" if options => input.fail = true,
            "--silent" if options => input.silent = true,
            "--show-error" if options => input.show_error = true,
            _ if options && (arg == "--noproxy" || arg.starts_with("--noproxy=")) => {
                let value = match arg.strip_prefix("--noproxy=") {
                    Some(value) => value,
                    None => args
                        .next()
                        .ok_or("--noproxy requires an argument")?
                        .as_str(),
                };
                if value != "*" {
                    return Err("this profile supports only --noproxy '*'");
                }
                input.require_direct = true;
            }
            _ if options && arg.starts_with('-') => {
                if arg.starts_with("--") || arg.len() == 1 {
                    return Err("unsupported option (supported: -f, -s, -S, --noproxy '*')");
                }
                for flag in arg[1..].chars() {
                    match flag {
                        'f' => input.fail = true,
                        's' => input.silent = true,
                        'S' => input.show_error = true,
                        _ => {
                            return Err(
                                "unsupported option (supported: -f, -s, -S, --noproxy '*')",
                            );
                        }
                    }
                }
            }
            _ if input.url.is_empty() => input.url = arg,
            _ => return Err("this profile accepts one HTTP(S) URL"),
        }
    }
    if input.url.is_empty() {
        return Err("no URL specified");
    }
    Ok(input)
}

/// Register with `shell.register_command("curl", create_curl_command(options))`.
/// All policy and byte handling run in Rust, including in NativeOnly mode.
pub fn create_curl_command(options: CurlOptions) -> RustCommand {
    Arc::new(move |ctx| {
        let mut out = CommandResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
            cwd: ctx.cwd.clone(),
            env: ctx.env.clone(),
        };
        let input = match parse(ctx.args) {
            Ok(input) => input,
            Err(message) => {
                out.exit_code = 2;
                out.stderr = format!("curl: (2) {message}\n");
                return Ok(out);
            }
        };
        let result = super::http::transfer(
            &options,
            input.url,
            input.require_direct,
            |status| {
                (input.fail && status >= 400)
                    .then(|| (22, format!("The requested URL returned error: {status}")))
            },
            ctx.budget(),
            &mut out.stdout,
        );
        if let Err((code, message)) = result {
            out.exit_code = code;
            if !input.silent || input.show_error {
                out.stderr = format!("curl: ({code}) {message}\n");
            }
        }
        Ok(out)
    })
}
