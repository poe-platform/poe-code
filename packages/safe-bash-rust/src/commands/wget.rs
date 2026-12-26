//! Wget's single-GET/stdout profile over the shared native HTTP capability.
pub use super::http::{HttpLimits as WgetLimits, HttpOptions as WgetOptions};
use crate::{CommandResult, RustCommand};
use safe_bash_command_wget::WgetArguments;
use std::sync::Arc;

/// Supply authority with `shell.register_command("wget", create_wget_command(options))`.
/// No transport or authorizer means no network access, including in hybrid mode.
pub fn create_wget_command(options: WgetOptions) -> RustCommand {
    Arc::new(move |ctx| {
        let mut out = CommandResult {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
            cwd: ctx.cwd.clone(),
            env: ctx.env.clone(),
        };
        let input = match WgetArguments::parse(ctx.args) {
            Ok(input) => input,
            Err(message) => {
                out.exit_code = 2;
                out.stderr = format!("wget: {message}\n");
                return Ok(out);
            }
        };
        let result = super::http::transfer(
            &options,
            input.url,
            input.no_proxy,
            |status| (!(200..300).contains(&status)).then(|| (22, format!("HTTP status {status}"))),
            ctx.budget(),
            &mut out.stdout,
        );
        if let Err((code, message)) = result {
            out.exit_code = match code {
                2 | 3 => 2,
                22 => 8,
                23 => 3,
                _ => 4,
            };
            if !input.quiet {
                out.stderr = format!("wget: {message}\n");
            }
        }
        Ok(out)
    })
}
