use super::{Scene, Statement, config::Theme, esc, measure, raster::Paint, scanner::check_label};

pub fn parse(
    statements: &[Statement],
    title: &mut Option<String>,
    description: &mut Option<String>,
    mut limit: usize,
    check: &mut dyn FnMut() -> Result<(), String>,
) -> Result<(), String> {
    // Mermaid 13 info ignores both frontmatter and in-body display titles.
    *title = None;
    let mut allow_show_info = true;
    let mut i = 0;
    while i < statements.len() {
        check()?;
        let statement = &statements[i];
        let mut text = statement.text.as_str();
        let fail = || {
            statement.error(
                "E_SYNTAX",
                &statement.text,
                "Expected info, optional showInfo, or title/accessibility metadata",
            )
        };
        limit = limit
            .checked_sub(text.len())
            .ok_or("mmdc: E_LIMIT: Info parsing budget exceeded\n")?;
        if i == 0 {
            if text.split_ascii_whitespace().next() != Some("info") {
                return Err(fail());
            }
            text = text[4..].trim_start();
        }
        if allow_show_info && text.split_ascii_whitespace().next() == Some("showInfo") {
            text = text[8..].trim_start();
            allow_show_info = false;
        }
        if text.is_empty() {
            i += 1;
            continue;
        }
        allow_show_info = false;
        if text.starts_with("title ") || text.starts_with("title\t") {
            check_label(text[6..].trim(), statement, &statement.text)?;
        } else if let Some(value) = text.strip_prefix("accTitle:") {
            check_label(value, statement, &statement.text)?;
            *title = (!value.trim().is_empty()).then(|| value.trim().into());
        } else if let Some(value) = text.strip_prefix("accDescr:") {
            check_label(value, statement, &statement.text)?;
            *description = (!value.trim().is_empty()).then(|| value.trim().into());
        } else if let Some(value) = text
            .strip_prefix("accDescr")
            .and_then(|s| s.trim_start().strip_prefix('{'))
        {
            let mut parts = vec![value];
            while !parts.last().unwrap().contains('}') {
                check()?;
                i += 1;
                let next = statements.get(i).ok_or_else(fail)?.text.as_str();
                limit = limit
                    .checked_sub(next.len())
                    .ok_or("mmdc: E_LIMIT: Info parsing budget exceeded\n")?;
                parts.push(next);
            }
            let last = parts.last_mut().unwrap();
            let (value, rest) = last.split_once('}').unwrap();
            if !rest.trim().is_empty() {
                return Err(fail());
            }
            *last = value;
            let value = parts.join("\n");
            check_label(&value, statement, &statement.text)?;
            *description = (!value.trim().is_empty()).then(|| value.trim().into());
        } else {
            return Err(fail());
        }
        i += 1;
    }
    Ok(())
}

pub fn layout(
    theme: &Theme,
    mut limit: usize,
    check: &mut dyn FnMut() -> Result<(), String>,
) -> Result<Scene, String> {
    check()?;
    // This is the targeted Mermaid compatibility version, not the host package version.
    let text = "v13.0.0";
    let (color, rgba) = theme.color("text");
    let font = &theme.font;
    limit = limit
        .checked_sub(1024)
        .ok_or("mmdc: E_LIMIT: Info layout budget exceeded\n")?;
    super::config::charge_attributes(&mut limit, &[(font, 1), (color, 1), (text, 2)])?;
    let width = measure(text, 32., false);
    Ok(Scene {
        width: 400.,
        height: 100.,
        elements: vec![format!(
            r#"<text class="version" x="100" y="40" fill="{color}" font-family="{font}" font-size="32" font-weight="400" text-anchor="middle">{}</text>"#,
            esc(text)
        )],
        paint: vec![Paint::Text {
            mono: false,
            italic: false,
            start: 100. - width / 2.,
            baseline: 40.,
            size: 32.,
            weight: 400,
            color: rgba,
            text: text.into(),
        }],
    })
}
