use super::{BuiltinOutcome, EvalError, EvalState, SHELL_BUILTINS};

impl EvalState<'_> {
    pub(super) fn is_builtin_disabled(&self, name: &str) -> bool {
        self.env
            .contains_key(&format!("\0builtin_disabled__{name}"))
    }

    pub(super) fn builtin_enable(&mut self, args: &[String]) -> Result<BuiltinOutcome, EvalError> {
        let mut disable = false;
        let mut all = false;
        let mut print = false;
        let mut special = false;
        let mut index = 0;
        while let Some(arg) = args.get(index) {
            self.budget.check_cancelled().map_err(EvalError::Budget)?;
            if arg == "--" {
                index += 1;
                break;
            }
            if !arg.starts_with('-') || arg == "-" {
                break;
            }
            if arg == "--help" {
                return Ok(BuiltinOutcome {
                    stdout: "enable: enable [-a] [-dnps] [-f filename] [name ...]\n    Enable and disable shell builtins.\n    -a: list all; -n: disable or list disabled; -p: print; -s: special builtins.\n".into(),
                    stderr: String::new(),
                    exit_code: 2,
                });
            }
            for flag in arg[1..].chars() {
                match flag {
                    'n' => disable = true,
                    'a' => all = true,
                    'p' => print = true,
                    's' => special = true,
                    _ => {
                        return Ok(BuiltinOutcome {
                            stdout: String::new(),
                            stderr: format!(
                                "enable: -{flag}: invalid option\nenable: usage: enable [-a] [-dnps] [-f filename] [name ...]\n"
                            ),
                            exit_code: 2,
                        });
                    }
                }
            }
            index += 1;
        }
        let mut out = BuiltinOutcome {
            stdout: String::new(),
            stderr: String::new(),
            exit_code: 0,
        };
        if print || index == args.len() {
            let mut names = SHELL_BUILTINS.to_vec();
            names.sort_unstable();
            for name in names {
                self.budget.check_cancelled().map_err(EvalError::Budget)?;
                if special
                    && !matches!(
                        name,
                        "." | ":"
                            | "break"
                            | "continue"
                            | "eval"
                            | "exec"
                            | "exit"
                            | "export"
                            | "readonly"
                            | "return"
                            | "set"
                            | "shift"
                            | "source"
                            | "times"
                            | "trap"
                            | "unset"
                    )
                {
                    continue;
                }
                let disabled = self.is_builtin_disabled(name);
                if all || disabled == disable {
                    out.stdout
                        .push_str(if disabled { "enable -n " } else { "enable " });
                    out.stdout.push_str(name);
                    out.stdout.push('\n');
                }
            }
        } else {
            for name in &args[index..] {
                self.budget.check_cancelled().map_err(EvalError::Budget)?;
                if !Self::is_shell_builtin_name(name) {
                    out.stderr
                        .push_str(&format!("enable: {name}: not a shell builtin\n"));
                    out.exit_code = 1;
                } else if disable {
                    self.env
                        .insert(format!("\0builtin_disabled__{name}"), "1".into());
                } else {
                    self.env.remove(&format!("\0builtin_disabled__{name}"));
                }
            }
        }
        Ok(out)
    }
}
