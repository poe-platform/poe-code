use super::{HybridBackend, ShellBindings, from_jstr, jstr};
use crate::budget::ShellLimits;
use crate::shell::{
    builtins::{clear_command_hashes, hash_ordered_entries},
    eval::{format_function_display, initialize_shell_variables},
    parser::{CommandNode, parse_script_with_extglob},
};
use crate::vfs::{bytes_to_stream_string, host_text, shell_text, stream_byte_len, stream_utf8};
use mcp_protocol_rust::json::{Limits, Value, parse, stringify};
use std::collections::{BTreeMap, BTreeSet};

const SET: &[&str] = &[
    "braceexpand",
    "hashall",
    "noglob",
    "noclobber",
    "allexport",
    "noexec",
    "pipefail",
    "errexit",
    "errtrace",
    "functrace",
    "physical",
    "nounset",
    "emacs",
    "histexpand",
    "history",
    "ignoreeof",
    "interactive-comments",
    "keyword",
    "monitor",
    "nolog",
    "notify",
    "onecmd",
    "posix",
    "privileged",
    "verbose",
    "vi",
];
const SHOPT: &[&str] = &[
    "cdable_vars",
    "checkhash",
    "shift_verbose",
    "dotglob",
    "globskipdots",
    "globstar",
    "nullglob",
    "patsub_replacement",
    "sourcepath",
    "varredir_close",
    "failglob",
    "lastpipe",
    "localvar_inherit",
    "inherit_errexit",
    "expand_aliases",
    "nocaseglob",
    "nocasematch",
    "xpg_echo",
    "extglob",
    "extdebug",
];

fn string(s: &str) -> Value {
    Value::String(jstr(&host_text(s)))
}

fn value(s: &str) -> Value {
    match stream_utf8(s) {
        Ok(text) => Value::String(jstr(&text)),
        Err(error) => Value::Array(
            error.into_bytes().into_iter().map(|byte| Value::Number(byte.into())).collect(),
        ),
    }
}

fn strings<'a>(items: impl IntoIterator<Item = &'a String>) -> Value {
    Value::Array(items.into_iter().map(|s| string(s)).collect())
}
fn object<'a>(fields: impl IntoIterator<Item = (&'a str, Value)>) -> Value {
    Value::Object(fields.into_iter().map(|(k, v)| (jstr(k), v)).collect())
}
fn entries(v: Option<&Value>) -> impl Iterator<Item = (String, &Value)> {
    let pairs = match v {
        Some(Value::Object(pairs)) => pairs.as_slice(),
        _ => &[],
    };
    pairs
        .iter()
        .map(|(k, v)| (shell_text(&from_jstr(k)).into_owned(), v))
}
fn text(v: &Value) -> Option<String> {
    match v {
        Value::String(s) => Some(shell_text(&from_jstr(s)).into_owned()),
        _ => None,
    }
}
fn read_value(v: &Value) -> Option<String> {
    match v {
        Value::Array(values) => {
            let bytes = values.iter().map(|value| match value {
                Value::Number(byte) if (0.0..=255.0).contains(byte) && byte.fract() == 0.0 => Some(*byte as u8),
                _ => None,
            }).collect::<Option<Vec<_>>>()?;
            Some(bytes_to_stream_string(&bytes))
        }
        _ => text(v),
    }
}
fn string_entries(v: Option<&Value>) -> impl Iterator<Item = (String, String)> {
    entries(v).filter_map(|(k, v)| Some((k, text(v)?)))
}
fn list(v: Option<&Value>) -> Vec<String> {
    match v {
        Some(Value::Array(a)) => a.iter().filter_map(text).collect(),
        _ => vec![],
    }
}
fn public_name(k: &str) -> bool {
    !k.is_empty() && !k.contains('\0') && !k.contains(['[', ']']) && k != "0"
}

impl HybridBackend {
    pub(crate) fn snapshot(
        &self,
        cwd: &str,
        env: &BTreeMap<String, String>,
        status: i32,
    ) -> String {
        let bindings = self.bindings.lock().unwrap();
        let mut arrays = BTreeMap::<&str, BTreeMap<&str, &str>>::new();
        let mut exported = BTreeSet::new();
        let mut readonly = Vec::new();
        let mut attrs = Vec::new();
        let mut aliases = Vec::new();
        let mut disabled_builtins = Vec::new();
        let mut readonly_fns = Vec::new();
        let mut variables = BTreeMap::new();
        for (k, v) in env {
            if let Some(name) = k.strip_prefix("\0builtin_disabled__") {
                disabled_builtins.push(string(name));
            } else if let Some(name) = k.strip_prefix("\0alias__") {
                aliases.push((jstr(name), string(v)));
            } else if let Some(name) = k.strip_prefix("\0readonly_fn__") {
                readonly_fns.push(string(name));
            } else if let Some(name) = k.strip_prefix("\0attr__").filter(|n| public_name(n)) {
                if v.contains('r') {
                    readonly.push(string(name));
                }
                if v.contains('x') {
                    exported.insert(name);
                }
                if v.contains(['a', 'A']) {
                    arrays.entry(name).or_default();
                }
                let flags: String = v.chars().filter(|c| "ilnu".contains(*c)).collect();
                if !flags.is_empty() {
                    attrs.push((jstr(name), string(&flags)));
                }
            } else if let Some(name) = k.strip_prefix("\0nameref__").filter(|n| public_name(n)) {
                variables.insert(name, value(v));
                attrs.push((jstr(name), string("n")));
            } else if let Some(name) = k
                .strip_prefix("\0keys__")
                .or_else(|| k.strip_prefix("\0assoc__"))
                .filter(|n| public_name(n))
            {
                arrays.entry(name).or_default();
            } else if let Some((name, key)) = k
                .strip_suffix(']')
                .and_then(|k| k.split_once('['))
                .filter(|(n, _)| public_name(n))
            {
                arrays.entry(name).or_default().insert(key, v);
            } else if public_name(k) {
                variables.insert(k.as_str(), value(v));
            }
        }
        if env.contains_key("OPTIND") && env.get("\0getopts_int").is_none_or(|v| v != "0") {
            let name = jstr("OPTIND");
            if let Some((_, value)) = attrs.iter_mut().find(|(key, _)| *key == name) {
                let mut flags = text(value).unwrap_or_default();
                if !flags.contains('i') {
                    flags.push('i');
                }
                *value = string(&flags);
            } else {
                attrs.push((name, string("i")));
            }
        }
        // DIRSTACK is a computed view of cwd and directoryStack.
        arrays.remove("DIRSTACK");
        variables.remove("DIRSTACK");
        let arrays = object(arrays.into_iter().map(|(name, mut elements)| {
            variables.remove(name);
            let assoc = env.contains_key(&format!("\0assoc__{name}"))
                || env
                    .get(&format!("\0attr__{name}"))
                    .is_some_and(|s| s.contains('A'));
            let keys = env.get(&format!("\0keys__{name}"));
            let mut ordered = Vec::with_capacity(elements.len());
            if assoc && let Some(keys) = keys {
                for key in keys.split('\x1f') {
                    if let Some(element) = elements.remove(key) {
                        ordered.push((jstr(&host_text(key)), value(element)));
                    }
                }
            }
            ordered.extend(
                elements
                    .into_iter()
                    .map(|(key, element)| (jstr(&host_text(key)), value(element))),
            );
            let mut fields = vec![
                ("kind", string(if assoc { "associative" } else { "indexed" })),
                ("assigned", Value::Bool(keys.is_some() || !ordered.is_empty())),
            ];
            if assoc {
                fields.push(("keyOrder", Value::Array(
                    ordered.iter().map(|(key, _)| Value::String(key.clone())).collect(),
                )));
            }
            fields.push(("elements", Value::Object(ordered)));
            (name, object(fields))
        }));
        exported.extend(
            variables.keys().copied().filter(|k| {
                *k != "BASH_COMMAND" && !env.contains_key(&format!("\0unexported__{k}"))
            }),
        );
        let stack = env
            .get("\0dirstack")
            .into_iter()
            .flat_map(|v| v.split('\x1f'))
            .map(string)
            .collect();
        let hashed_commands = hash_ordered_entries(env).into_iter().map(|(name, path)| {
            let hits = env.get(&format!("\0hash_hits__{name}"))
                .and_then(|value| value.parse::<u64>().ok()).unwrap_or(0);
            let mut fields = vec![("path", string(&path)), ("hits", Value::Number(hits as f64))];
            if env.get(&format!("\0hash_dot__{name}")).is_some_and(|value| value == "1") {
                fields.push(("checkDot", Value::Bool(true)));
            }
            (jstr(&host_text(&name)), object(fields))
        }).collect();
        let options = object([("set", SET), ("shopt", SHOPT)].into_iter().flat_map(
            |(prefix, names)| {
                names.iter().map(move |&name| {
                    let flag = env
                        .get(&format!("\0{prefix}_{name}"))
                        .map_or(matches!(name, "braceexpand" | "hashall" | "patsub_replacement" | "sourcepath" | "globskipdots"), |v| v == "1");
                    (name, Value::Bool(flag))
                })
            },
        ));
        let seconds_origin = crate::vfs::now_ms() - crate::commands::virtual_clock_elapsed_ms()
            + env.get("\0seconds_origin_ms").and_then(|s| s.parse::<f64>().ok()).unwrap_or(0.0);
        // Virtual sleeps can advance beyond wall time; ordinary execution must
        // never move an existing wall-clock origin forward.
        let seconds_origin = env.get("\0seconds_wall_origin_ms")
            .and_then(|s| s.parse::<f64>().ok()).map_or(seconds_origin, |origin| origin.min(seconds_origin));
        let mut getopts = vec![("index", Value::Number(
            env.get("\0getopts_index").and_then(|s| s.parse::<usize>().ok()).unwrap_or(0) as f64,
        ))];
        if let Some((argument, offset)) = env.get("\0getopts_active_arg")
            .and_then(|s| s.parse::<usize>().ok())
            .zip(env.get("\0getopts_active_off").and_then(|s| s.parse::<usize>().ok()))
        {
            getopts.push(("active", object([
                ("argument", Value::Number(argument as f64)),
                ("offset", Value::Number(offset as f64)),
            ])));
        }
        stringify(&object([
            ("cwd", Value::String(jstr(cwd))),
            ("arg0", string(env.get("0").map(String::as_str).unwrap_or("virtual-bash"))),
            ("bashArgv0Disabled", Value::Bool(env.contains_key("\0bash_argv0_disabled"))),
            ("globIgnoreActive", Value::Bool(!env.contains_key("\0globignore_inherited") && env.get("GLOBIGNORE").is_some_and(|value| !value.is_empty()))),
            ("status", Value::Number(status.into())),
            (
                "umask",
                Value::Number(
                    env.get("\0umask")
                        .and_then(|s| u32::from_str_radix(s, 8).ok())
                        .unwrap_or(0o22)
                        .into(),
                ),
            ),
            ("variablesComplete", Value::Bool(true)),
            ("getopts", object(getopts)),
            ("randomSeed", Value::Number(env.get("\0random_seed").and_then(|s| s.parse::<u64>().ok()).unwrap_or(1) as f64)),
            ("randomDisabled", Value::Bool(env.get("\0random_disabled").is_some_and(|v| v == "1"))),
            ("secondsOrigin", Value::Number(seconds_origin)),
            ("secondsDisabled", Value::Bool(env.get("\0seconds_disabled").is_some_and(|v| v == "1"))),
            ("variables", object(variables)),
            ("aliases", Value::Object(aliases)),
            ("hashedCommands", Value::Object(hashed_commands)),
            ("disabledBuiltins", Value::Array(disabled_builtins)),
            ("arrays", arrays),
            ("variableAttributes", Value::Object(attrs)),
            ("readonlyVariables", Value::Array(readonly)),
            (
                "exported",
                Value::Array(exported.into_iter().map(string).collect()),
            ),
            ("directoryStack", Value::Array(stack)),
            ("options", options),
            ("positionalParams", Value::Array(bindings.positional.iter().map(|s| value(s)).collect())),
            ("exportedFunctions", strings(&bindings.exported_functions)),
            ("readonlyFunctions", Value::Array(readonly_fns)),
            (
                "functions",
                object(
                    bindings
                        .functions
                        .iter()
                        .map(|(k, body)| (k.as_str(), string(&format_function_display(k, body)))),
                ),
            ),
        ]))
    }

    pub(crate) fn restore(
        &self,
        input: &[u8],
        env: &mut BTreeMap<String, String>,
        limits: &ShellLimits,
    ) -> Result<String, String> {
        let v = parse(
            input,
            Limits {
                max_bytes: limits.max_input_bytes,
                max_depth: 8,
                max_nodes: limits.max_input_bytes,
            },
        )
        .map_err(|e| e.to_string())?;
        let cwd = v
            .get("cwd")
            .and_then(text)
            .ok_or("Session state needs cwd")?;
        let cwd = crate::vfs::normalize_posix_path(&cwd);
        let positional: Vec<_> = match v.get("positionalParams") {
            Some(Value::Array(values)) => values.iter().filter_map(read_value).collect(),
            _ => vec![],
        };
        if positional.iter().map(|s| stream_byte_len(s)).sum::<usize>() > limits.max_expansion_bytes
        {
            return Err("Shell limit exceeded: maxExpansionBytes".into());
        }
        let disabled_builtins = list(v.get("disabledBuiltins"));
        if disabled_builtins
            .iter()
            .map(|name| stream_byte_len(name))
            .sum::<usize>()
            > limits.max_expansion_bytes
        {
            return Err("Shell limit exceeded: maxExpansionBytes".into());
        }
        env.retain(|key, _| !key.starts_with("\0builtin_disabled__"));
        for name in disabled_builtins {
            env.insert(format!("\0builtin_disabled__{name}"), "1".into());
        }
        let exported: BTreeSet<_> = list(v.get("exported")).into_iter().collect();
        initialize_shell_variables(env);
        let optind_exported = env.contains_key("OPTIND") && !env.contains_key("\0unexported__OPTIND");
        env.insert("OPTIND".into(), "1".into());
        if !optind_exported { env.insert("\0unexported__OPTIND".into(), "1".into()); }
        env.insert("\0getopts_int".into(), "0".into());
        for (key, value) in [
            ("\0getopts_index", v.get("getopts").and_then(|cursor| cursor.get("index"))),
            ("\0getopts_active_arg", v.get("getopts").and_then(|cursor| cursor.get("active")).and_then(|active| active.get("argument"))),
            ("\0getopts_active_off", v.get("getopts").and_then(|cursor| cursor.get("active")).and_then(|active| active.get("offset"))),
        ] {
            env.remove(key);
            if let Some(Value::Number(n)) = value {
                env.insert(key.into(), (*n as usize).to_string());
            }
        }
        let mut optind_attributes = if optind_exported { "x" } else { "" }.to_string();
        if v.get("variableAttributes").is_none() { optind_attributes.push('i'); }
        env.insert("\0attr__OPTIND".into(), optind_attributes);
        if v.get("variablesComplete") == Some(&Value::Bool(true)) {
            env.retain(|key, _| !public_name(key)
                && !key.starts_with("\0attr__")
                && !key.starts_with("\0unexported__"));
            env.insert("\0opterr_unset__".into(), "1".into());
            env.insert("\0bash_argv0_initialized".into(), "1".into());
        }
        for (k, s) in entries(v.get("variables"))
            .filter(|(k, _)| public_name(k))
            .filter_map(|(k, v)| Some((k, read_value(v)?)))
        {
            if !exported.contains(&k) {
                env.insert(format!("\0unexported__{k}"), "1".into());
            }
            if k == "BASH_ARGV0" {
                env.insert("\0bash_argv0_initialized".into(), "1".into());
            }
            env.insert(k, s);
        }
        if v.get("globIgnoreActive") == Some(&Value::Bool(false)) {
            env.insert("\0globignore_inherited".into(), "1".into());
        } else {
            env.remove("\0globignore_inherited");
        }
        env.insert("PWD".into(), cwd.clone());
        let mut alias_bytes = 0;
        for (name, val) in string_entries(v.get("aliases")) {
            alias_bytes += stream_byte_len(&name) + stream_byte_len(&val);
            if alias_bytes > limits.max_expansion_bytes {
                return Err("Shell limit exceeded: maxExpansionBytes".into());
            }
            env.insert(format!("\0alias__{name}"), val);
        }
        clear_command_hashes(env);
        let mut hash_bytes = 0;
        let mut hash_order = Vec::new();
        for (name, entry) in entries(v.get("hashedCommands")) {
            let Some(path) = entry.get("path").and_then(text) else { continue };
            hash_bytes += stream_byte_len(&name) + stream_byte_len(&path);
            if hash_bytes > limits.max_expansion_bytes {
                return Err("Shell limit exceeded: maxExpansionBytes".into());
            }
            let hits = match entry.get("hits") {
                Some(Value::Number(hits)) => *hits as u64,
                _ => 0,
            };
            env.insert(format!("\0hash__{name}"), path);
            env.insert(format!("\0hash_hits__{name}"), hits.to_string());
            if entry.get("checkDot") == Some(&Value::Bool(true)) {
                env.insert(format!("\0hash_dot__{name}"), "1".into());
            }
            hash_order.push(name);
        }
        if !hash_order.is_empty() {
            env.insert("\0hash_order".into(), hash_order.join("\n"));
        }
        for (name, arr) in entries(v.get("arrays")).filter(|(k, _)| public_name(k)) {
            let assoc = arr.get("kind").and_then(text).as_deref() == Some("associative");
            if assoc {
                env.insert(format!("\0assoc__{name}"), "1".into());
            }
            env.insert(
                format!("\0attr__{name}"),
                if assoc { "A" } else { "a" }.into(),
            );
            env.remove(&name);
            let mut keys = vec![];
            let mut elements: Vec<_> = entries(arr.get("elements"))
                .filter_map(|(key, v)| Some((key, read_value(v)?))).collect();
            if assoc && matches!(arr.get("keyOrder"), Some(Value::Array(_))) {
                let mut values: BTreeMap<_, _> = elements.into_iter().collect();
                elements = list(arr.get("keyOrder")).into_iter()
                    .filter_map(|key| values.remove(&key).map(|value| (key, value)))
                    .collect();
            }
            for (key, val) in elements {
                if !assoc && key.parse::<u64>().is_err() {
                    continue;
                }
                if key == "0" {
                    env.insert(name.clone(), val.clone());
                }
                env.insert(format!("{name}[{key}]"), val);
                keys.push(key);
            }
            if !assoc {
                keys.sort_by_key(|k| k.parse::<u64>().unwrap());
            }
            if !keys.is_empty() || arr.get("assigned") != Some(&Value::Bool(false)) {
                env.insert(format!("\0keys__{name}"), keys.join("\x1f"));
            }
        }
        for (k, flags) in
            string_entries(v.get("variableAttributes")).filter(|(k, _)| public_name(k))
        {
            if flags.contains('n')
                && let Some(target) = env.get(&k).cloned()
            {
                env.insert(format!("\0nameref__{k}"), target);
            }
            let attributes = env.entry(format!("\0attr__{k}")).or_default();
            attributes.retain(|c| !"ilnu".contains(c));
            attributes.extend(flags.chars().filter(|c| "ilnu".contains(*c)));
        }
        if let Some(attrs) = v.get("variableAttributes") {
            let integer = attrs
                .get("OPTIND")
                .and_then(text)
                .is_some_and(|s| s.contains('i'));
            env.insert(
                "\0getopts_int".into(),
                if integer { "1" } else { "0" }.into(),
            );
        }
        for k in exported.iter().filter(|k| public_name(k)) {
            env.remove(&format!("\0unexported__{k}"));
            env.entry(format!("\0attr__{k}")).or_default().push('x');
        }
        for k in list(v.get("readonlyVariables"))
            .into_iter()
            .filter(|k| public_name(k))
        {
            env.entry(format!("\0attr__{k}")).or_default().push('r');
        }
        for k in list(v.get("readonlyFunctions")) {
            env.insert(format!("\0readonly_fn__{k}"), "1".into());
        }
        if let Some(Value::Number(n)) = v.get("umask") {
            env.insert("\0umask".into(), format!("{:04o}", (*n as u32) & 0o777));
        }
        if let Some(Value::Number(n)) = v.get("status") {
            env.insert("\0last_exit".into(), (*n as i32).to_string());
        }
        if let Some(Value::Number(seed)) = v.get("randomSeed") {
            env.insert("\0random_seed".into(), (*seed as u64).to_string());
        }
        if let Some(Value::Bool(disabled)) = v.get("randomDisabled") {
            env.insert("\0random_disabled".into(), if *disabled { "1" } else { "0" }.into());
        }
        if let Some(Value::Number(origin)) = v.get("secondsOrigin") {
            // The next execution starts its virtual clock at zero.
            env.insert("\0seconds_origin_ms".into(), ((*origin - crate::vfs::now_ms()).floor() as i64).to_string());
            env.insert("\0seconds_wall_origin_ms".into(), origin.to_string());
        }
        if let Some(Value::Bool(disabled)) = v.get("secondsDisabled") {
            env.insert("\0seconds_disabled".into(), if *disabled { "1" } else { "0" }.into());
        }
        if let Some(arg0) = v.get("arg0").and_then(text) {
            env.insert("0".into(), arg0);
        }
        if let Some(Value::Bool(disabled)) = v.get("bashArgv0Disabled") {
            if *disabled {
                env.insert("\0bash_argv0_disabled".into(), "1".into());
            } else {
                env.remove("\0bash_argv0_disabled");
            }
        }
        let stack = list(v.get("directoryStack"));
        if !stack.is_empty() {
            env.insert("\0dirstack".into(), stack.join("\x1f"));
        }
        for (prefix, names) in [("set", SET), ("shopt", SHOPT)] {
            for &name in names {
                if let Some(Value::Bool(b)) = v.get("options").and_then(|opts| opts.get(name)) {
                    env.insert(
                        format!("\0{prefix}_{name}"),
                        if *b { "1" } else { "0" }.into(),
                    );
                }
            }
        }
        let extglob = env.get("\0shopt_extglob").is_some_and(|v| v == "1");
        let mut functions = BTreeMap::new();
        for (name, src) in string_entries(v.get("functions")) {
            if stream_byte_len(&src) > limits.max_source_bytes {
                return Err("Shell limit exceeded: maxSourceBytes".into());
            }
            if let Ok(script) = parse_script_with_extglob(&src, extglob)
                && let [list] = script.lists.as_slice()
                && !list.background
                && list.rest.is_empty()
                && !list.first.negated
                && let [CommandNode::FuncDef { body, .. }] = list.first.commands.as_slice()
            {
                if limits.max_parse_units == 0 {
                    return Err("Shell limit exceeded: maxParseUnits".into());
                }
                functions.insert(name, *body.clone());
            }
        }
        *self.bindings.lock().unwrap() = ShellBindings {
            functions,
            positional,
            exported_functions: list(v.get("exportedFunctions")).into_iter().collect(),
        };
        Ok(host_text(&cwd).into_owned())
    }
}

#[cfg(test)]
mod tests {
    use crate::shell::fixtures::{seed_directory};
    use crate::{MemoryVfs, Shell, ShellOptions};
    use std::sync::Arc;

    #[test]
    fn session_values_preserve_bytes_and_reject_invalid_byte_arrays() {
        let bytes: Vec<u8> = (0..=255).collect();
        let encoded = super::value(&crate::vfs::bytes_to_stream_string(&bytes));
        let decoded = super::read_value(&encoded).unwrap();
        assert_eq!(crate::vfs::stream_string_to_bytes(&decoded), bytes);
        assert_eq!(super::read_value(&super::Value::Array(vec![])), Some(String::new()));
        for input in ["[-1]", "[256]", "[1.5]", "[255,null]", "[true]", "[\"128\"]", "[[128]]"] {
            let value = super::parse(input.as_bytes(), super::Limits::default()).unwrap();
            assert_eq!(super::read_value(&value), None, "{input}");
        }
    }

    #[test]
    fn byte_values_survive_json_session_checkpoints() {
        let (mut original, _) = Shell::with_memory_fs();
        let setup = r#"value=$'\377\376'; declare -a arr=([3]=$'\200x'); declare -A map=([key]=$'\201'); set -- $'\377x'; label='雪 café  $(touch /replayed)'"#;
        let probe = r#"printf '%s|%s|%s|%s|%s' "$value" "${arr[3]}" "$1" "${map[key]}" "$label"; test ! -e /replayed"#;
        let continuous = original.exec(&format!("{setup}\n{probe}")).unwrap();
        assert_eq!(continuous.exit_code, 0, "{}", continuous.stderr);
        assert_eq!(crate::vfs::stream_string_to_bytes(&continuous.stdout),
            [b"\xff\xfe|\x80x|\xffx|\x81|".as_slice(), "雪 café  $(touch /replayed)".as_bytes()].concat());
        let snapshot: serde_json::Value = serde_json::from_str(&original.session_snapshot(0)).unwrap();
        assert_eq!(snapshot["variables"]["value"], serde_json::json!([255, 254]));
        assert_eq!(snapshot["arrays"]["arr"]["elements"]["3"], serde_json::json!([128, 120]));
        assert_eq!(snapshot["arrays"]["map"]["elements"]["key"], serde_json::json!([129]));
        assert_eq!(snapshot["positionalParams"], serde_json::json!([[255, 120]]));
        assert_eq!(snapshot["variables"]["label"], "雪 café  $(touch /replayed)");
        let state = serde_json::to_vec(&snapshot).unwrap();
        let (mut cold, _) = Shell::with_memory_fs();
        for shell in [&mut original, &mut cold] {
            shell.restore_session(&state).unwrap();
            let result = shell.exec(probe).unwrap();
            assert_eq!((result.exit_code, result.stdout, result.stderr),
                (continuous.exit_code, continuous.stdout.clone(), continuous.stderr.clone()));
        }
    }

    #[test]
    fn session_restore_accepts_typed_byte_values() {
        let (mut shell, _) = Shell::with_memory_fs();
        shell.restore_session(br#"{"cwd":"/","variables":{"value":[255,128]},"arrays":{"a":{"kind":"indexed","elements":{"3":[254]},"assigned":true}},"positionalParams":[[253,120]]}"#).unwrap();
        let result = shell.exec(r#"printf '%s|%s|%s' "$value" "${a[3]}" "$1""#).unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stderr, "");
        assert_eq!(crate::vfs::stream_string_to_bytes(&result.stdout), [255, 128, 124, 254, 124, 253, 120]);
    }

    #[test]
    fn getopts_cursor_survives_session_restore() {
        let (mut original, _) = Shell::with_memory_fs();
        original.exec("set -- -abc; getopts abc flag").unwrap();
        let snapshot: serde_json::Value = serde_json::from_str(&original.session_snapshot(0)).unwrap();
        assert_eq!(snapshot["getopts"], serde_json::json!({
            "index": 1, "active": { "argument": 0, "offset": 2 },
        }));
        let state = serde_json::to_vec(&snapshot).unwrap();
        let probe = "getopts abc flag; printf '%s|%s\\n' \"$flag\" \"$OPTIND\"";
        let (mut cold, _) = Shell::with_memory_fs();
        for shell in [&mut original, &mut cold] {
            shell.restore_session(&state).unwrap();
            let restored: serde_json::Value = serde_json::from_str(&shell.session_snapshot(0)).unwrap();
            assert_eq!(restored["getopts"], snapshot["getopts"]);
            for expected in ["b|1\n", "c|2\n", "?|2\n"] {
                let result = shell.exec(probe).unwrap();
                assert_eq!((result.exit_code, result.stdout.as_str(), result.stderr.as_str()),
                    (0, expected, ""));
                let state = shell.session_snapshot(0);
                shell.restore_session(state.as_bytes()).unwrap();
            }
        }
    }

    #[test]
    fn getopts_restore_clears_previous_cluster_cursor() {
        let (mut shell, _) = Shell::with_memory_fs();
        for (cursor, expected) in [
            (None, "a|1\n"),
            (Some(serde_json::json!({ "index": 0 })), "a|1\n"),
            (Some(serde_json::json!({ "index": 2 })), "d|3\n"),
        ] {
            shell.exec("OPTIND=1; getopts abc flag -abc").unwrap();
            let mut state = serde_json::json!({ "cwd": "/" });
            if let Some(cursor) = cursor {
                state["getopts"] = cursor;
            }
            shell.restore_session(&serde_json::to_vec(&state).unwrap()).unwrap();
            let result = shell.exec("getopts abcd flag -abc -d; echo \"$flag|$OPTIND\"").unwrap();
            assert_eq!(result.stdout, expected);
            assert_eq!(result.stderr, "");
        }
    }

    #[test]
    fn random_progress_survives_session_restore() {
        for setup in ["RANDOM=42; first=$RANDOM", "first=$RANDOM"] {
            let (mut original, _) = Shell::with_memory_fs();
            let probe = "printf '%s|%s\\n' \"$first\" \"$RANDOM\"";
            assert_eq!(original.exec(setup).unwrap().exit_code, 0);
            let snapshot: serde_json::Value = serde_json::from_str(&original.session_snapshot(0)).unwrap();
            let state = serde_json::to_vec(&snapshot).unwrap();
            let continuous = original.exec(probe).unwrap();
            assert_eq!(continuous.exit_code, 0, "{}", continuous.stderr);
            let (mut cold, _) = Shell::with_memory_fs();
            for shell in [&mut original, &mut cold] {
                shell.restore_session(&state).unwrap();
                // Taking another snapshot must not draw a random sample.
                let restored: serde_json::Value = serde_json::from_str(&shell.session_snapshot(0)).unwrap();
                let result = shell.exec(probe).unwrap();
                assert_eq!((result.exit_code, result.stdout, result.stderr),
                    (continuous.exit_code, continuous.stdout.clone(), continuous.stderr.clone()));
                assert_eq!(restored["randomSeed"], snapshot["randomSeed"]);
            }
            assert!(snapshot["randomSeed"].is_u64());
        }
    }

    #[test]
    fn command_hashes_survive_session_restore() {
        let (mut original, _) = Shell::with_memory_fs();
        let setup = "mkdir -p /bin; printf ':\\n' > /bin/hash-tool; chmod +x /bin/hash-tool; PATH=.:/bin; hash-tool; hash -p /fixed/reference/audit-tool audit-tool; hash -p '/雪/$(touch replayed) café' '工具'";
        let probe = "hash -t audit-tool; hash -t '工具'; hash; test ! -e /replayed";
        let continuous = original.exec(&format!("{setup}\n{probe}")).unwrap();
        assert_eq!(continuous.exit_code, 0, "{}", continuous.stderr);
        assert_eq!(original.exec(setup).unwrap().exit_code, 0);
        let state = original.session_snapshot(0);
        let snapshot: serde_json::Value = serde_json::from_str(&state).unwrap();
        assert_eq!(snapshot["hashedCommands"], serde_json::json!({
            "hash-tool": { "path": "/bin/hash-tool", "hits": 1, "checkDot": true },
            "audit-tool": { "path": "/fixed/reference/audit-tool", "hits": 0 },
            "工具": { "path": "/雪/$(touch replayed) café", "hits": 0 },
        }));
        let (mut cold, _) = Shell::with_memory_fs();
        for shell in [&mut original, &mut cold] {
            shell.restore_session(state.as_bytes()).unwrap();
            let result = shell.exec(probe).unwrap();
            assert_eq!((result.exit_code, result.stdout, result.stderr),
                (continuous.exit_code, continuous.stdout.clone(), continuous.stderr.clone()));
            shell.restore_session(br#"{"cwd":"/","hashedCommands":{}}"#).unwrap();
            assert_eq!(shell.exec("hash -t audit-tool").unwrap().exit_code, 1);
        }
    }

    #[test]
    fn command_hash_restore_enforces_expansion_bytes() {
        let state = r#"{"cwd":"/","hashedCommands":{"工具":{"path":"/雪","hits":7}}}"#;
        for max_expansion_bytes in [9, 10] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.set_limits(crate::budget::ShellLimits {
                max_expansion_bytes,
                ..Default::default()
            });
            let result = shell.restore_session(state.as_bytes());
            if max_expansion_bytes == 9 {
                assert_eq!(result.unwrap_err(), "Shell limit exceeded: maxExpansionBytes");
            } else {
                result.unwrap();
                let snapshot: serde_json::Value = serde_json::from_str(&shell.session_snapshot(0)).unwrap();
                assert_eq!(snapshot["hashedCommands"]["工具"]["hits"], 7);
            }
        }
    }

    #[test]
    fn disabled_builtins_survive_session_restore() {
        use crate::BackendMode;
        let fs = Arc::new(MemoryVfs::new().fuse());
        let options = ShellOptions {
            mode: BackendMode::NativeOnly,
            ..Default::default()
        };
        let mut original = Shell::new(fs.clone(), options.clone());
        assert_eq!(original.exec("enable -n echo cd").unwrap().exit_code, 0);
        let state = original.session_snapshot(0);
        let snapshot = super::parse(state.as_bytes(), super::Limits::default()).unwrap();
        assert_eq!(
            super::list(snapshot.get("disabledBuiltins")),
            ["cd", "echo"]
        );
        let mut restored = Shell::new(fs, options);
        restored.restore_session(state.as_bytes()).unwrap();
        assert_eq!(restored.exec("builtin echo hidden").unwrap().exit_code, 1);
        assert_eq!(
            restored.exec("enable -n").unwrap().stdout,
            "enable -n cd\nenable -n echo\n"
        );
        assert_eq!(
            restored
                .exec("enable echo; builtin echo restored")
                .unwrap()
                .stdout,
            "restored\n"
        );
        let state = restored.session_snapshot(0);
        original.restore_session(state.as_bytes()).unwrap();
        assert_eq!(original.exec("enable -n").unwrap().stdout, "enable -n cd\n");
    }

    #[test]
    fn cold_session_identity_defaults_survive_restore() {
        let (mut original, fs) = Shell::with_memory_fs();
        original.exec(":").unwrap();
        let state = original.session_snapshot(0);
        let snapshot = super::parse(state.as_bytes(), super::Limits::default()).unwrap();
        let variables = snapshot.get("variables").unwrap();
        for (name, expected) in [
            ("UID", "1000"), ("EUID", "1000"), ("PPID", "0"), ("SHLVL", "1"),
            ("PS4", "+ "), ("OSTYPE", "linux-gnu"), ("HOSTTYPE", "x86_64"),
            ("MACHTYPE", "x86_64-pc-linux-gnu"), ("HOSTNAME", "sandbox"),
        ] {
            assert_eq!(variables.get(name).and_then(super::text).as_deref(), Some(expected), "{name}");
        }
        for name in ["UID", "EUID", "PPID"] {
            assert_eq!(snapshot.get("variableAttributes").unwrap().get(name).and_then(super::text).as_deref(), Some("i"));
            assert!(super::list(snapshot.get("readonlyVariables")).contains(&name.to_string()));
        }
        assert!(super::list(snapshot.get("exported")).contains(&"SHLVL".to_string()));
        assert_eq!(snapshot.get("disabledBuiltins"), Some(&super::Value::Array(vec![])));
        for name in ["emacs", "histexpand", "history", "ignoreeof", "interactive-comments", "keyword", "monitor", "nolog", "notify", "onecmd", "posix", "privileged", "verbose", "vi"] {
            assert_eq!(snapshot.get("options").unwrap().get(name), Some(&super::Value::Bool(false)), "{name}");
        }
        let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
        restored.restore_session(state.as_bytes()).unwrap();
        restored.exec(":").unwrap();
        let restored_state = restored.session_snapshot(0);
        assert_eq!(super::parse(restored_state.as_bytes(), super::Limits::default()).unwrap(), snapshot);
        for sh in [&mut original, &mut restored] {
            let result = sh.exec("printf '%s:%s:%s\\n' \"$SHLVL\" \"$PPID\" \"$UID\"; bash -c 'printf \"%s:%s\\n\" \"$SHLVL\" \"$PPID\"'").unwrap();
            assert_eq!(result.stdout, "1:0:1000\n2:1\n", "{result:?}");
            let script = sh.exec(r#"printf '%s\n' 'printf "%s:%s\n" "$SHLVL" "$PPID"' > /child; bash /child; (printf '%s:%s\n' "$SHLVL" "$PPID")"#).unwrap();
            assert_eq!(script.stdout, "2:1\n1:0\n", "{script:?}");
            let readonly = sh.exec("UID=7").unwrap();
            assert_ne!(readonly.exit_code, 0);
            assert!(readonly.stderr.contains("readonly"), "{readonly:?}");
            for (command, expected) in [
                (r#"exec bash -c 'printf "%s:%s\n" "$SHLVL" "$PPID"'"#, "1:0\n"),
                ("exec bash /child", "1:0\n"),
                (r#"exec timeout 1 bash -c 'printf "%s:%s\n" "$SHLVL" "$PPID"'"#, "1:1\n"),
                (r#"exec env bash -c 'printf "%s:%s\n" "$SHLVL" "$PPID"'"#, "1:0\n"),
                (r#"(exec bash -c 'echo "$PPID"')"#, "1\n"),
                (r#"echo "$(exec bash -c 'echo "$PPID"')""#, "1\n"),
                (r#"exec xargs bash -c 'echo "$PPID"' </dev/null"#, "1\n"),
                (r#"exec env SHLVL=4 bash -c 'printf "%s\n" "$SHLVL"'"#, "5\n"),
                ("exec printenv SHLVL", "0\n"),
            ] {
                let replaced = sh.exec(command).unwrap();
                assert_eq!(replaced.stdout, expected, "{command}: {replaced:?}");
            }
        }
    }

    #[test]
    fn cold_session_initializes_identity_after_environment_bindings() {
        for (inherited, expected) in [("7", "8"), ("-2", "0"), ("bad", "1"), ("9007199254740992", "1")] {
            let (mut shell, _) = Shell::with_memory_fs();
            shell.set_env("UID", "42");
            shell.set_env("PPID", "999");
            shell.set_env("SHLVL", inherited);
            let result = shell.exec("printf '%s:%s:%s:%s\\n' \"$UID\" \"$EUID\" \"$PPID\" \"$SHLVL\"").unwrap();
            assert_eq!(result.stdout, format!("42:42:0:{expected}\n"), "{result:?}");
            let result = shell.exec("printf '%s\\n' \"$SHLVL\"").unwrap();
            assert_eq!(result.stdout, format!("{expected}\n"));
        }
    }

    #[test]
    fn cold_session_preserves_unset_defaults() {
        let (mut original, fs) = Shell::with_memory_fs();
        original.exec("unset IFS OPTERR PS4 HOSTNAME OPTIND").unwrap();
        let snapshot = original.session_snapshot(0);
        let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
        restored.restore_session(snapshot.as_bytes()).unwrap();
        let result = restored.exec("printf '%s|%s|%s|%s|%s\\n' \"${IFS-unset}\" \"${OPTERR-unset}\" \"${PS4-unset}\" \"${HOSTNAME-unset}\" \"${OPTIND-unset}\"").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "unset|unset|unset|unset|unset\n");
    }

    #[test]
    fn partial_session_keeps_default_variables() {
        let (mut restored, _) = Shell::with_memory_fs();
        restored.restore_session(br#"{"cwd":"/","variables":{"custom":"value"}}"#).unwrap();
        let result = restored.exec("printf '%s|%s|%s\\n' \"${IFS+set}\" \"$OPTERR\" \"$custom\"").unwrap();
        assert_eq!(result.exit_code, 0, "{}", result.stderr);
        assert_eq!(result.stdout, "set|1|value\n");
    }

    #[test]
    fn cold_session_preserves_seconds_clock_and_disabled_state() {
        for (setup, expected) in [
            ("sleep 2; SECONDS=1000; sleep 3", "1003\n"),
            ("unset SECONDS", "unset\n"),
            ("unset SECONDS; SECONDS=plain", "plain\n"),
        ] {
            let (mut original, fs) = Shell::with_memory_fs();
            assert_eq!(original.exec(setup).unwrap().exit_code, 0);
            let snapshot = original.session_snapshot(0);
            let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
            restored.restore_session(snapshot.as_bytes()).unwrap();
            let result = restored.exec("printf '%s\\n' \"${SECONDS-unset}\"").unwrap();
            assert_eq!(result.exit_code, 0, "{}", result.stderr);
            assert_eq!(result.stdout, expected, "{setup}");
        }
    }

    #[test]
    fn cold_session_preserves_arg0_and_disabled_argv0_binding() {
        for (setup, expected, after_assignment) in [
            ("BASH_ARGV0=saved", "saved:saved\n", "next:next\n"),
            ("BASH_ARGV0=", ":\n", "next:next\n"),
            ("BASH_ARGV0=saved; unset BASH_ARGV0", "saved:unset\n", "saved:next\n"),
            ("BASH_ARGV0=saved; unset BASH_ARGV0; BASH_ARGV0=plain", "saved:plain\n", "saved:next\n"),
        ] {
            let (mut original, fs) = Shell::with_memory_fs();
            assert_eq!(original.exec(setup).unwrap().exit_code, 0);
            let snapshot = original.session_snapshot(0);
            let script = "printf '%s:%s\\n' \"$0\" \"${BASH_ARGV0-unset}\"; BASH_ARGV0=next; printf '%s:%s\\n' \"$0\" \"$BASH_ARGV0\"";
            assert_eq!(original.exec(script).unwrap().stdout, format!("{expected}{after_assignment}"));
            for reused in [false, true] {
                let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
                if reused {
                    restored.exec("unset BASH_ARGV0").unwrap();
                }
                restored.restore_session(snapshot.as_bytes()).unwrap();
                let result = restored.exec(script).unwrap();
                assert_eq!(result.exit_code, 0, "{}", result.stderr);
                assert_eq!(result.stderr, "");
                assert_eq!(result.stdout, format!("{expected}{after_assignment}"), "{setup}; reused={reused}");
            }
        }
    }

    #[test]
    fn cold_session_retains_physical_and_trace_options() {
        for option in ["physical", "errtrace", "functrace", "extdebug"] {
            let (mut original, fs) = Shell::with_memory_fs();
            let (enable, check) = if option == "extdebug" {
                (format!("shopt -s {option}"), format!("shopt -q {option}"))
            } else {
                (format!("set -o {option}"), format!("test -o {option}"))
            };
            assert_eq!(original.exec(&enable).unwrap().exit_code, 0);
            let snapshot = original.session_snapshot(0);
            let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
            restored.restore_session(snapshot.as_bytes()).unwrap();
            let result = restored.exec(&check).unwrap();
            assert_eq!(result.exit_code, 0, "{option}: {}", result.stderr);
        }
    }

    #[test]
    fn cold_session_snapshot_uses_the_hashall_default() {
        let (mut original, _) = Shell::with_memory_fs();
        original.exec(":").unwrap();
        let state = original.session_snapshot(0);
        let snapshot = super::parse(state.as_bytes(), super::Limits::default()).unwrap();
        assert_eq!(
            snapshot.get("options").unwrap().get("hashall"),
            Some(&super::Value::Bool(true))
        );
    }

    #[test]
    fn cold_session_restore_preserves_supported_shell_options() {
        let fs = MemoryVfs::new();
        seed_directory(&fs, "/work").unwrap();
        let mut original = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
        let setup = original
            .exec("shopt -s cdable_vars checkhash shift_verbose; set +h; dest=/work")
            .unwrap();
        assert_eq!(setup.exit_code, 0, "{}", setup.stderr);
        let snapshot = original.session_snapshot(setup.exit_code);
        let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
        restored.restore_session(snapshot.as_bytes()).unwrap();
        let result = restored.exec("cd dest; pwd; shopt -q checkhash shift_verbose; echo $?; shopt -qo hashall; echo $?").unwrap();
        assert_eq!(result.stdout, "/work\n/work\n0\n1\n", "{result:?}");
        assert_eq!(result.stderr, "");
    }

    #[test]
    fn cold_session_preserves_optind_integer_mode() {
        for (setup, flags, expected) in [
            (":", Some("i"), "3\n"),
            ("declare +i OPTIND", None, "1+2\n"),
            ("unset OPTIND; OPTIND=1", None, "1+2\n"),
            ("unset OPTIND; declare -i OPTIND=1", Some("i"), "3\n"),
        ] {
            let (mut original, fs) = Shell::with_memory_fs();
            original.exec(setup).unwrap();
            let state = original.session_snapshot(0);
            let snapshot = super::parse(state.as_bytes(), super::Limits::default()).unwrap();
            assert_eq!(
                snapshot
                    .get("variableAttributes")
                    .unwrap()
                    .get("OPTIND")
                    .and_then(super::text)
                    .as_deref(),
                flags,
                "{setup}"
            );
            let mut restored = Shell::new(Arc::new(fs.fuse()), ShellOptions::default());
            restored.restore_session(state.as_bytes()).unwrap();
            for sh in [&mut original, &mut restored] {
                let result = sh.exec("OPTIND=1+2; echo \"$OPTIND\"").unwrap();
                assert_eq!(result.stdout, expected, "{setup}: {result:?}");
                assert_eq!(result.stderr, "");
            }
        }
    }
}
