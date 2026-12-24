use super::{AstGrepOptions, AstMatch, AstSearchRule, ast_unicode_col};

pub(super) fn message(
    template: &str,
    matched: &AstMatch,
    lines: &[&str],
    output: &mut impl FnMut(&[&str]) -> Result<(), String>,
) -> Result<(), String> {
    let mut rest = template;
    while let Some(offset) = rest.find('$') {
        output(&[&rest[..offset]])?;
        rest = &rest[offset..];
        let prefix = rest.bytes().take(3).take_while(|&b| b == b'$').count();
        let name = &rest[prefix..];
        if !name.starts_with(|c: char| c == '_' || c.is_ascii_uppercase()) {
            output(&["$"])?;
            rest = &rest[1..];
            continue;
        }
        let length = name
            .bytes()
            .take_while(|b| *b == b'_' || b.is_ascii_uppercase() || b.is_ascii_digit())
            .count();
        if let Some(capture) = matched.captures.iter().find(|c| c.name == name[..length]) {
            // Messages have no outer indentation. Native captures remove their
            // original leading spaces from continuation lines (512-byte lookbehind).
            let indent = capture.nodes.first().map_or(0, |node| {
                let (line, column) = node.start;
                if column > 512 || column == 512 && line > 0 {
                    0
                } else {
                    lines[line][..column]
                        .bytes()
                        .take_while(|&b| b == b' ')
                        .count()
                }
            });
            for line in capture.text.split_inclusive('\n') {
                let spaces = line.bytes().take(indent).take_while(|&b| b == b' ').count();
                output(&[if spaces == indent {
                    &line[spaces..]
                } else {
                    line
                }])?;
            }
        }
        rest = &name[length..];
    }
    output(&[rest])
}

fn display_width(text: &str) -> usize {
    text.chars()
        .map(|ch| match ch {
            '\t' => 4,
            '\r' => 0,
            _ => terminal_png_rust::svg::display_width(ch.encode_utf16(&mut [0; 2]), 0),
        })
        .sum()
}

pub(super) fn render(
    matched: &AstMatch,
    rule: &AstSearchRule,
    file: &str,
    lines: &[&str],
    options: &AstGrepOptions,
    mut output: impl FnMut(&[&str]) -> Result<(), String>,
) -> Result<(), String> {
    let severity = match rule.severity.as_deref().unwrap_or("hint") {
        "hint" => "help",
        "info" => "note",
        other => other,
    };
    output(&[severity, "[", rule.id.as_deref().unwrap_or(""), "]: "])?;
    message(
        rule.message.as_deref().unwrap_or(""),
        matched,
        lines,
        &mut output,
    )?;
    output(&["\n"])?;

    let node = matched.node;
    let (start, end) = (node.start.0, node.end.0);
    let width = (end + 1).to_string().len();
    let gutter = " ".repeat(width + 1);
    let column = ast_unicode_col(lines[start], node.start.1) + 1;
    output(&[&format!("{gutter}┌─ {file}:{}:{column}\n", start + 1)])?;
    let multiline = start != end;
    output(&[&gutter, if multiline { "│  \n" } else { "│\n" }])?;
    let mut line = start;
    while line <= end {
        if line - start == options.before.saturating_add(1)
            && end.saturating_sub(options.after).saturating_sub(line) > 1
        {
            output(&[&gutter, "· │\n"])?;
            line = end - options.after;
        }
        let displayed = lines[line].replace('\t', "    ").replace('\r', "");
        output(&[&format!("{:width$} │ ", line + 1)])?;
        if multiline {
            output(&[if line == start { "╭ " } else { "│ " }])?;
        }
        output(&[&displayed, "\n"])?;
        if !multiline {
            let before = display_width(&lines[line][..node.start.1]);
            let length = display_width(&lines[line][node.start.1..node.end.1]).max(1);
            output(&[
                &gutter,
                "│ ",
                &" ".repeat(before),
                &"^".repeat(length),
                "\n",
            ])?;
        }
        line += 1;
    }
    if multiline {
        let length = display_width(&lines[end][..node.end.1]).max(1);
        output(&[&gutter, "│ ╰", &"─".repeat(length), "^\n"])?;
    }
    if let Some(note) = rule.note.as_deref().filter(|note| !note.is_empty()) {
        output(&[&gutter, "│\n"])?;
        for (index, line) in note.split('\n').enumerate() {
            output(&[&gutter, if index == 0 { "= " } else { "  " }, line, "\n"])?;
        }
    }
    output(&["\n"])
}
