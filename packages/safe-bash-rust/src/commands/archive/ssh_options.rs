use std::collections::BTreeMap;

pub(super) fn parse(option: &str) -> Result<(String, Vec<String>), String> {
    let ws = [' ', '\t', '\r', '\n'];
    let line = option
        .trim_start_matches(ws)
        .trim_end_matches([' ', '\t', '\r', '\n', '\x0c']);
    let end = line
        .find([' ', '\t', '\r', '\n', '='])
        .unwrap_or(line.len());
    let key = line[..end].to_ascii_lowercase();
    let rest = line[end..].trim_start_matches(ws);
    let rest = rest
        .strip_prefix('=')
        .unwrap_or(rest)
        .trim_start_matches(ws);
    if rest.is_empty() {
        return Err(format!("no argument after keyword \"{key}\""));
    }
    if matches!(
        key.as_str(),
        "proxycommand" | "remotecommand" | "localcommand"
    ) {
        return Ok((key, vec![rest.to_string()]));
    }
    let mut chars = rest.chars().peekable();
    let mut values = Vec::new();
    while let Some(&first) = chars.peek() {
        if first == '#' {
            break;
        }
        let mut value = String::new();
        let mut quote = None;
        while let Some(mut c) = chars.next() {
            if c == '\\'
                && chars.peek().is_some_and(|&n| {
                    matches!(n, '\'' | '"' | '\\') || (n == ' ' && quote.is_none())
                })
            {
                c = chars.next().unwrap();
            } else if quote == Some(c) {
                quote = None;
                continue;
            } else if quote.is_none() {
                if c == ' ' || c == '\t' {
                    break;
                }
                if c == '\'' || c == '"' {
                    quote = Some(c);
                    continue;
                }
            }
            value.push(c);
        }
        if quote.is_some() {
            return Err("invalid quotes".into());
        }
        values.push(value);
        while chars.next_if(|c| matches!(c, ' ' | '\t')).is_some() {}
    }
    if values.is_empty() || values.iter().any(String::is_empty) {
        return Err("Missing argument.".into());
    }
    Ok((key, values))
}

pub(super) fn set(
    settings: &mut BTreeMap<String, Vec<String>>,
    key: &str,
    values: Vec<String>,
) -> Result<(), String> {
    let words = matches!(
        key,
        "localforward"
            | "remoteforward"
            | "userknownhostsfile"
            | "globalknownhostsfile"
            | "sendenv"
            | "setenv"
            | "ipqos"
    );
    if values.is_empty() || values.iter().any(String::is_empty) {
        return Err(format!("no argument after keyword \"{key}\""));
    }
    if values.len() > 1 && !words {
        return Err(format!("keyword {key} extra arguments at end of line"));
    }
    let mut value = values.join(" ");
    match key {
        "batchmode"
        | "checkhostip"
        | "compression"
        | "clearallforwardings"
        | "exitonforwardfailure"
        | "forwardx11"
        | "forwardx11trusted"
        | "gatewayports"
        | "hashknownhosts"
        | "hostbasedauthentication"
        | "identitiesonly"
        | "kbdinteractiveauthentication"
        | "passwordauthentication"
        | "permitlocalcommand"
        | "proxyusefdpass"
        | "stdinnull"
        | "forkafterauthentication"
        | "streamlocalbindunlink"
        | "tcpkeepalive"
        | "visualhostkey"
        | "canonicalizefallbacklocal" => {
            value.make_ascii_lowercase();
            if !matches!(value.as_str(), "yes" | "no") {
                return Err(format!("unsupported option \"{value}\" for {key}"));
            }
        }
        "connecttimeout" if value == "none" => {}
        "connecttimeout"
        | "canonicalizemaxdots"
        | "connectionattempts"
        | "numberofpasswordprompts"
        | "serveralivecountmax"
        | "serveraliveinterval"
        | "requiredrsasize" => {
            if !value.bytes().all(|b| b.is_ascii_digit()) {
                return Err(format!("invalid value for {key}: {value}"));
            }
            value = value
                .parse::<u32>()
                .map_err(|_| format!("invalid value for {key}: {value}"))?
                .to_string();
        }
        "ciphers" | "macs" => {
            let supported: &[&str] = if key == "ciphers" {
                &[
                    "3des-cbc",
                    "aes128-cbc",
                    "aes192-cbc",
                    "aes256-cbc",
                    "aes128-ctr",
                    "aes192-ctr",
                    "aes256-ctr",
                    "aes128-gcm@openssh.com",
                    "aes256-gcm@openssh.com",
                    "chacha20-poly1305@openssh.com",
                ]
            } else {
                &[
                    "hmac-sha1",
                    "hmac-sha1-96",
                    "hmac-sha2-256",
                    "hmac-sha2-512",
                    "umac-64@openssh.com",
                    "umac-128@openssh.com",
                    "hmac-sha1-etm@openssh.com",
                    "hmac-sha1-96-etm@openssh.com",
                    "hmac-sha2-256-etm@openssh.com",
                    "hmac-sha2-512-etm@openssh.com",
                    "umac-64-etm@openssh.com",
                    "umac-128-etm@openssh.com",
                ]
            };
            if value.split(',').any(|name| !supported.contains(&name)) {
                return Err(format!("unsupported algorithm in {key}: {value}"));
            }
        }
        "localforward" | "remoteforward" => {
            let fields = if values.len() == 2 {
                values
            } else {
                // CLI -L/-R use colons instead of the config line's separating space.
                let mut depth = 0;
                let parts: Vec<&str> = value
                    .split(|c| {
                        if c == '[' {
                            depth += 1;
                        }
                        if c == ']' {
                            depth -= 1;
                        }
                        c == ':' && depth == 0
                    })
                    .collect();
                match parts.as_slice() {
                    [port, host, target] => vec![port.to_string(), format!("{host}:{target}")],
                    [bind, port, host, target] => {
                        vec![format!("{bind}:{port}"), format!("{host}:{target}")]
                    }
                    _ => return Err(format!("invalid forwarding specification: {value}")),
                }
            };
            let mut rendered = Vec::new();
            for (i, endpoint) in fields.iter().enumerate() {
                let (host, port) = match endpoint.rsplit_once(':') {
                    Some((host, port)) if !host.is_empty() => (Some(host), port),
                    None if i == 0 => (None, endpoint.as_str()),
                    _ => return Err(format!("invalid forwarding specification: {value}")),
                };
                if !port.bytes().all(|b| b.is_ascii_digit()) || port.parse::<u16>().is_err() {
                    return Err(format!("invalid forwarding specification: {value}"));
                }
                rendered.push(match host {
                    Some(host) => format!(
                        "[{}]:{port}",
                        host.strip_prefix('[')
                            .and_then(|s| s.strip_suffix(']'))
                            .unwrap_or(host)
                    ),
                    None => port.to_string(),
                });
            }
            value = rendered.join(" ");
        }
        "user"
        | "hostname"
        | "identityfile"
        | "certificatefile"
        | "forwardagent"
        | "proxycommand"
        | "proxyjump"
        | "remotecommand"
        | "localcommand"
        | "bindaddress"
        | "bindinterface"
        | "controlpath"
        | "tag"
        | "escapechar"
        | "hostkeyalias"
        | "identityagent"
        | "userknownhostsfile"
        | "globalknownhostsfile"
        | "sendenv"
        | "setenv"
        | "ipqos" => {}
        _ => return Err(format!("Bad configuration option: {key}")),
    }
    let stored = settings.entry(key.to_string()).or_default();
    if stored.is_empty()
        || (matches!(
            key,
            "identityfile"
                | "certificatefile"
                | "localforward"
                | "remoteforward"
                | "sendenv"
                | "setenv"
        ) && !stored.contains(&value))
    {
        stored.push(value);
    }
    Ok(())
}
