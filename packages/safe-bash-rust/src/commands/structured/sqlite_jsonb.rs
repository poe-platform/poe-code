use super::sqlite_json;

fn malformed() -> String {
    "Error: stepping, malformed JSON\n".into()
}

// Validate sizes against the enclosing bytes before touching a payload. In
// particular, an attacker-controlled 64-bit header never drives an allocation.
fn header(bytes: &[u8], start: usize, limit: usize) -> Result<(u8, usize, usize), String> {
    if start >= limit {
        return Err(malformed());
    }
    let kind = bytes[start] & 15;
    let code = bytes[start] >> 4;
    if kind > 12 {
        return Err(malformed());
    }
    let mut offset = start + 1;
    let mut size = usize::from(code);
    if code > 11 {
        let width = 1 << (code - 12);
        if width > limit - offset {
            return Err(malformed());
        }
        size = 0;
        for _ in 0..width {
            size = size
                .checked_mul(256)
                .and_then(|n| n.checked_add(bytes[offset].into()))
                .ok_or_else(malformed)?;
            offset += 1;
        }
    }
    if size > limit - offset || kind <= 2 && size != 0 {
        return Err(malformed());
    }
    Ok((kind, offset, offset + size))
}

pub(super) fn is_jsonb(bytes: &[u8]) -> bool {
    header(bytes, 0, bytes.len()).is_ok_and(|(_, _, end)| end == bytes.len())
}

pub(super) fn decode(bytes: &[u8]) -> Result<String, String> {
    if header(bytes, 0, bytes.len())?.2 != bytes.len() {
        return Err(malformed());
    }
    let mut output = String::new();
    let mut stack: Vec<(u8, usize, usize)> = Vec::new();
    let mut cursor = 0;
    while cursor < bytes.len() || !stack.is_empty() {
        if let Some(&(kind, end, count)) = stack.last()
            && cursor == end
        {
            if kind == 12 && count % 2 != 0 {
                return Err(malformed());
            }
            output.push(if kind == 11 { ']' } else { '}' });
            stack.pop();
            continue;
        }
        let limit = stack.last().map_or(bytes.len(), |frame| frame.1);
        let (kind, offset, end) = header(bytes, cursor, limit)?;
        if let Some((parent, _, count)) = stack.last_mut() {
            if *parent == 12 && *count % 2 == 0 && !(7..=10).contains(&kind) {
                return Err(malformed());
            }
            if *count > 0 {
                output.push(if *parent == 12 && *count % 2 == 1 {
                    ':'
                } else {
                    ','
                });
            }
            *count += 1;
        }
        match kind {
            0..=2 => {
                if offset != cursor + 1 {
                    return Err(malformed());
                }
                output.push_str(["null", "true", "false"][usize::from(kind)]);
            }
            11..=12 => {
                if stack.len() >= 1000 {
                    return Err(malformed());
                }
                output.push(if kind == 11 { '[' } else { '{' });
                stack.push((kind, end, 0));
                cursor = offset;
                continue;
            }
            _ => {
                let text = std::str::from_utf8(&bytes[offset..end]).map_err(|_| malformed())?;
                match kind {
                    3..=6 => {
                        if !text.starts_with(|c: char| c == '-' || c == '.' || c.is_ascii_digit()) {
                            return Err(malformed());
                        }
                        let number = sqlite_json::canonicalize(text, true, false)?;
                        if !number.starts_with(|c: char| c == '-' || c.is_ascii_digit()) {
                            return Err(malformed());
                        }
                        if kind == 3
                            && !text
                                .strip_prefix('-')
                                .unwrap_or(text)
                                .bytes()
                                .all(|b| b.is_ascii_digit())
                        {
                            return Err(malformed());
                        }
                        if kind == 4
                            && !text.strip_prefix('-').unwrap_or(text).starts_with("0x")
                            && !text.strip_prefix('-').unwrap_or(text).starts_with("0X")
                        {
                            return Err(malformed());
                        }
                        if (kind == 5 || kind == 6) && !text.contains(['.', 'e', 'E']) {
                            return Err(malformed());
                        }
                        if (kind == 3 || kind == 5) && number != text {
                            return Err(malformed());
                        }
                        output.push_str(&number);
                    }
                    10 => output.push_str(&super::escape_json_str(text)),
                    9 => {
                        let mut quoted = String::from("\"");
                        let mut chars = text.chars();
                        while let Some(c) = chars.next() {
                            match c {
                                '\\' => {
                                    quoted.push(c);
                                    quoted.push(chars.next().ok_or_else(malformed)?);
                                }
                                '"' => quoted.push_str("\\\""),
                                c if c < ' ' => return Err(malformed()),
                                _ => quoted.push(c),
                            }
                        }
                        quoted.push('"');
                        output.push_str(&sqlite_json::canonicalize(&quoted, true, false)?);
                    }
                    _ => {
                        if kind == 7 && text.contains('\\') {
                            return Err(malformed());
                        }
                        output.push_str(&sqlite_json::canonicalize(
                            &format!("\"{text}\""),
                            false,
                            false,
                        )?);
                    }
                }
            }
        }
        cursor = end;
    }
    Ok(output)
}

struct Node {
    kind: u8,
    start: usize,
    end: usize,
    size: usize,
}

fn header_size(size: usize) -> usize {
    match size {
        0..=11 => 1,
        12..=255 => 2,
        256..=65535 => 3,
        _ => 5,
    }
}

// The caller supplies canonical JSON. Measure in preorder and emit once, so
// deep nesting cannot repeatedly copy or retain whole child payloads.
pub(super) fn encode(
    json: &str,
    budget: Option<&crate::ExecutionBudget>,
) -> Result<Vec<u8>, String> {
    let limits = budget.map(|b| b.limits.clone()).unwrap_or_default();
    let check = |size: usize, name: &str, limit: usize| {
        if size > limit {
            let error = crate::ShellLimits::limit_error(name, limit);
            return Err(budget.map_or_else(|| error.clone(), |b| b.record_exceeded(error.clone())));
        }
        Ok(())
    };
    let bytes = json.as_bytes();
    let mut nodes: Vec<Node> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut i = 0;
    while i < bytes.len() {
        if let Some(budget) = budget {
            budget.check_cancelled()?;
        }
        // Vec capacities grow geometrically; admit the next capacity before
        // recording another node. Include the source and eventual binary copy.
        let node_capacity = (nodes.len() + 1)
            .next_power_of_two()
            .max(4)
            .max(nodes.capacity());
        let stack_capacity = (stack.len() + 1)
            .next_power_of_two()
            .max(4)
            .max(stack.capacity());
        check(
            bytes
                .len()
                .saturating_mul(2)
                .saturating_add(node_capacity.saturating_mul(std::mem::size_of::<Node>()))
                .saturating_add(stack_capacity.saturating_mul(std::mem::size_of::<usize>())),
            "maxMemoryBytes",
            limits.max_memory_bytes,
        )?;
        let ch = bytes[i];
        i += 1;
        if ch == b',' || ch == b':' {
            continue;
        }
        let index;
        if ch == b']' || ch == b'}' {
            index = stack.pop().ok_or_else(malformed)?;
        } else {
            index = nodes.len();
            let mut node = Node {
                kind: 0,
                start: i,
                end: i,
                size: 0,
            };
            if ch == b'[' || ch == b'{' {
                node.kind = if ch == b'[' { 11 } else { 12 };
                nodes.push(node);
                stack.push(index);
                continue;
            }
            if ch == b'"' {
                node.kind = 7;
                while bytes[i] != b'"' {
                    if bytes[i] == b'\\' {
                        node.kind = 8;
                        i += 1;
                    }
                    i += 1;
                }
                node.end = i;
                i += 1;
            } else {
                node.start = i - 1;
                while i < bytes.len() && !b",:]}".contains(&bytes[i]) {
                    i += 1;
                }
                node.end = i;
                node.kind = match ch {
                    b'n' => 0,
                    b't' => 1,
                    b'f' => 2,
                    _ => {
                        if bytes[node.start..node.end]
                            .iter()
                            .any(|b| b".eE".contains(b))
                        {
                            5
                        } else {
                            3
                        }
                    }
                };
                if node.kind <= 2 {
                    node.end = node.start;
                }
            }
            node.size = node.end - node.start;
            nodes.push(node);
        }
        let size = nodes[index]
            .size
            .checked_add(header_size(nodes[index].size))
            .ok_or_else(malformed)?;
        if size > u32::MAX as usize {
            return Err(malformed());
        }
        if let Some(&parent) = stack.last() {
            nodes[parent].size = nodes[parent].size.checked_add(size).ok_or_else(malformed)?;
        }
    }
    let root = nodes.first().ok_or_else(malformed)?;
    check(
        header_size(root.size) + root.size,
        "maxOutputBytes",
        limits.max_output_bytes,
    )?;
    let mut output = Vec::with_capacity(header_size(root.size) + root.size);
    for node in nodes {
        let width = header_size(node.size) - 1;
        let code = match width {
            0 => node.size as u8,
            1 => 12,
            2 => 13,
            _ => 14,
        };
        output.push(node.kind | code << 4);
        for shift in (0..width).rev() {
            output.push((node.size >> (8 * shift)) as u8);
        }
        if node.kind < 11 {
            output.extend_from_slice(&bytes[node.start..node.end]);
        }
    }
    Ok(output)
}
