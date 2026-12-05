//! Bounded rich-text replacement. A character diff keeps unchanged DrawingML
//! runs and fields instead of flattening the text body's original formatting.
use super::*;

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    Text,
    Break,
    Paragraph,
}
#[derive(Clone, Copy)]
struct Glyph {
    value: char,
    paragraph: usize,
    run: Option<usize>,
    kind: Kind,
    original: Option<usize>,
}
struct Content<'a> {
    paragraphs: Vec<&'a Element>,
    runs: Vec<(usize, &'a Element, std::ops::Range<usize>)>,
    glyphs: Vec<Glyph>,
    first_runs: Vec<Option<usize>>,
}
fn run_text(node: &Element) -> String {
    child(node, MAIN, "t")
        .map(|t| {
            t.children
                .iter()
                .filter_map(|n| match n {
                    Node::Text(s, _) | Node::Cdata(s) => Some(s.as_str()),
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default()
}
fn content<'a>(body: &'a Element, work: &mut usize) -> Result<Content<'a>, String> {
    let paragraphs: Vec<_> = children(body)
        .filter(|e| e.namespace == MAIN && local(e) == "p")
        .collect();
    if paragraphs.is_empty() {
        return Err("Drawing text needs a paragraph".into());
    }
    let mut first_runs = vec![None; paragraphs.len()];
    let mut runs = Vec::new();
    let mut glyphs = Vec::new();
    for (paragraph, node) in paragraphs.iter().enumerate() {
        pay(work, 128)?;
        if paragraph > 0 {
            glyphs.push(Glyph {
                value: '\n',
                paragraph,
                run: None,
                kind: Kind::Paragraph,
                original: Some(glyphs.len()),
            });
        }
        for run in
            children(node).filter(|e| e.namespace == MAIN && matches!(local(e), "r" | "fld" | "br"))
        {
            pay(work, 128)?;
            let index = runs.len();
            first_runs[paragraph].get_or_insert(index);
            let start = glyphs.len();
            let (text, kind) = if local(run) == "br" {
                ("\n".into(), Kind::Break)
            } else {
                (run_text(run), Kind::Text)
            };
            pay(work, text.len().saturating_mul(64))?;
            for value in text.chars() {
                glyphs.push(Glyph {
                    value,
                    paragraph,
                    run: Some(index),
                    kind,
                    original: Some(glyphs.len()),
                });
            }
            runs.push((paragraph, run, start..glyphs.len()));
        }
    }
    Ok(Content {
        paragraphs,
        runs,
        glyphs,
        first_runs,
    })
}
pub(super) fn read(body: &Element, work: &mut usize) -> Result<String, String> {
    Ok(content(body, work)?
        .glyphs
        .iter()
        .map(|g| g.value)
        .collect())
}

// Myers' shortest edit path. Frontiers retain only the d+1 reachable diagonals,
// so sparse edits in long text need O(D²) trace memory, not an N×M matrix.
fn matches(old: &[Glyph], new: &[char], work: &mut usize) -> Result<Vec<Option<usize>>, String> {
    pay(work, new.len().saturating_mul(16))?;
    let mut mapped = vec![None; new.len()];
    let mut prefix = 0;
    while prefix < old.len().min(new.len()) && old[prefix].value == new[prefix] {
        mapped[prefix] = Some(prefix);
        prefix += 1;
    }
    let mut suffix = 0;
    while suffix < old.len().min(new.len()) - prefix
        && old[old.len() - suffix - 1].value == new[new.len() - suffix - 1]
    {
        mapped[new.len() - suffix - 1] = Some(old.len() - suffix - 1);
        suffix += 1;
    }
    let n = old.len() - prefix - suffix;
    let m = new.len() - prefix - suffix;
    if n == 0 || m == 0 {
        return Ok(mapped);
    }
    // A highly unequal replacement has a large edit distance even when the
    // shorter side is tiny. A bounded LCS table avoids quadratic Myers traces
    // for clearing long captions or replacing them with a few characters.
    if n.min(m) <= 32 {
        let width = m + 1;
        let cells = (n + 1)
            .checked_mul(width)
            .ok_or("Drawing text exceeds its editing limit")?;
        pay(work, cells.saturating_mul(4))?;
        let mut lengths = vec![0u8; cells];
        for x in (0..n).rev() {
            for y in (0..m).rev() {
                lengths[x * width + y] = if old[prefix + x].value == new[prefix + y] {
                    1 + lengths[(x + 1) * width + y + 1]
                } else {
                    lengths[(x + 1) * width + y].max(lengths[x * width + y + 1])
                };
            }
        }
        let (mut x, mut y) = (0, 0);
        while x < n && y < m {
            if old[prefix + x].value == new[prefix + y] {
                mapped[prefix + y] = Some(prefix + x);
                x += 1;
                y += 1;
            } else if lengths[(x + 1) * width + y] >= lengths[x * width + y + 1] {
                x += 1;
            } else {
                y += 1;
            }
        }
        return Ok(mapped);
    }
    let mut trace: Vec<Vec<isize>> = Vec::new();
    let mut distance = 0;
    'search: for d in 0..=n + m {
        pay(work, (d + 1).saturating_mul(32))?;
        let mut next = Vec::with_capacity(d + 1);
        for i in 0..=d {
            let k = 2 * i as isize - d as isize;
            let mut x = if d == 0 {
                0
            } else {
                let prev = &trace[d - 1];
                if i == 0 || (i < d && prev[i - 1] < prev[i]) {
                    prev[i]
                } else {
                    prev[i - 1] + 1
                }
            };
            let mut y = x - k;
            while x >= 0
                && y >= 0
                && (x as usize) < n
                && (y as usize) < m
                && old[prefix + x as usize].value == new[prefix + y as usize]
            {
                pay(work, 16)?;
                x += 1;
                y += 1;
            }
            next.push(x);
            if x >= n as isize && y >= m as isize {
                trace.push(next);
                distance = d;
                break 'search;
            }
        }
        trace.push(next);
    }
    let mut x = n as isize;
    let mut y = m as isize;
    for d in (1..=distance).rev() {
        let k = x - y;
        let i = ((k + d as isize) / 2) as usize;
        let prev = &trace[d - 1];
        let down = i == 0 || (i < d && prev[i - 1] < prev[i]);
        let px = if down { prev[i] } else { prev[i - 1] };
        let py = px - if down { k + 1 } else { k - 1 };
        while x > px && y > py {
            x -= 1;
            y -= 1;
            mapped[prefix + y as usize] = Some(prefix + x as usize);
        }
        x = px;
        y = py;
    }
    while x > 0 && y > 0 {
        x -= 1;
        y -= 1;
        mapped[prefix + y as usize] = Some(prefix + x as usize);
    }
    Ok(mapped)
}
fn literal_run(
    source: Option<&Element>,
    paragraph: &Element,
    text: String,
    work: &mut usize,
) -> Result<Element, String> {
    let mut run = if let Some(source) = source.filter(|e| local(e) == "r") {
        copy(source, work)?
    } else {
        let mut run = element("r", MAIN);
        let properties = source
            .and_then(|e| child(e, MAIN, "rPr"))
            .or_else(|| child(paragraph, MAIN, "endParaRPr"));
        if let Some(properties) = properties {
            let mut properties = copy(properties, work)?;
            if local(&properties) == "endParaRPr" {
                properties.tag = "a:rPr".into();
                properties.attrs.push(("xmlns:a".into(), MAIN.into()));
            }
            run.children.push(Node::Element(properties));
        }
        run
    };
    let mut value = if let Some(value) = child(&run, MAIN, "t") {
        copy(value, work)?
    } else {
        element("t", MAIN)
    };
    if text.starts_with([' ', '\t', '\n', '\r']) || text.ends_with([' ', '\t', '\n', '\r']) {
        value.attrs.retain(|(key, _)| key != "xml:space");
        value.attrs.push(("xml:space".into(), "preserve".into()));
    }
    value.children = vec![Node::Text(text, None)];
    value.self_closing = false;
    if let Some(index) = run
        .children
        .iter()
        .position(|n| matches!(n,Node::Element(e) if e.namespace==MAIN&&local(e)=="t"))
    {
        run.children[index] = Node::Element(value);
    } else {
        run.children.push(Node::Element(value));
    }
    run.self_closing = false;
    Ok(run)
}
fn paragraph(
    source: usize,
    glyphs: &[Glyph],
    original: &Content<'_>,
    used: &mut BTreeSet<usize>,
    work: &mut usize,
) -> Result<Element, String> {
    let template = original.paragraphs[source];
    let mut node = copy(template, work)?;
    if !used.insert(source) {
        node.attrs
            .retain(|(key, _)| key == "xmlns" || key.starts_with("xmlns:"));
        node.children.retain(|n|matches!(n,Node::Element(e) if e.namespace==MAIN&&matches!(local(e),"pPr"|"endParaRPr")));
    }
    let mut insertion = None;
    let mut retained = 0;
    node.children.retain(|n| {
        if matches!(n,Node::Element(e) if e.namespace==MAIN&&matches!(local(e),"r"|"fld"|"br")) {
            insertion.get_or_insert(retained);
            false
        } else {
            retained += 1;
            true
        }
    });
    let insertion=insertion.unwrap_or_else(||node.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==MAIN&&matches!(local(e),"endParaRPr"|"extLst"))).unwrap_or(node.children.len()));
    let mut runs = Vec::new();
    let mut start = 0;
    while start < glyphs.len() {
        pay(work, 256)?;
        let glyph = glyphs[start];
        let source_run = glyph.run.map(|i| original.runs[i].1);
        if glyph.kind == Kind::Break {
            runs.push(Node::Element(match source_run {
                Some(node) => copy(node, work)?,
                None => element("br", MAIN),
            }));
            start += 1;
            continue;
        }
        let mut end = start + 1;
        while end < glyphs.len() && glyphs[end].kind == Kind::Text && glyphs[end].run == glyph.run {
            end += 1;
        }
        let text: String = glyphs[start..end].iter().map(|g| g.value).collect();
        // An unchanged field stays a field. Changing its cached characters makes
        // that run literal, so Excel does not silently regenerate the old value.
        let unchanged = glyph.run.is_some_and(|index| {
            let span = &original.runs[index].2;
            span.len() == end - start
                && span
                    .clone()
                    .map(Some)
                    .eq(glyphs[start..end].iter().map(|g| g.original))
        });
        let run = if unchanged {
            copy(source_run.unwrap(), work)?
        } else {
            literal_run(source_run, template, text, work)?
        };
        runs.push(Node::Element(run));
        start = end;
    }
    node.children.splice(insertion..insertion, runs);
    node.self_closing = node.children.is_empty();
    Ok(node)
}
pub(in crate::commands::spreadsheet) fn replace(body: &mut Element, text: &str, work: &mut usize) -> Result<bool, String> {
    pay(work, text.len().saturating_mul(128))?;
    if text
        .chars()
        .any(|c| !matches!(c,'\t'|'\n'|'\r'|' '..='\u{d7ff}'|'\u{e000}'..='\u{fffd}'|'\u{10000}'..))
    {
        return Err("Drawing text contains an invalid XML character".into());
    }
    let text = text.replace("\r\n", "\n").replace('\r', "\n");
    let original = content(body, work)?;
    if original.glyphs.iter().map(|g| g.value).eq(text.chars()) {
        return Ok(false);
    }
    let chars: Vec<_> = text.chars().collect();
    let mapped = matches(&original.glyphs, &chars, work)?;
    let mut next_old = original.glyphs.len();
    let mut following = vec![next_old; mapped.len()];
    for (index, mapped) in mapped.iter().enumerate().rev() {
        if let Some(old) = mapped {
            next_old = *old;
        }
        following[index] = next_old;
    }
    let mut output = Vec::with_capacity(chars.len());
    let mut cursor = 0;
    for (index, value) in chars.into_iter().enumerate() {
        if let Some(old) = mapped[index] {
            let glyph = original.glyphs[old];
            cursor = old + 1;
            output.push(glyph);
            continue;
        }
        let next = following[index];
        let source = if cursor < next {
            original.glyphs.get(cursor)
        } else {
            original
                .glyphs
                .get(cursor.saturating_sub(1))
                .filter(|g| g.kind != Kind::Paragraph)
                .or_else(|| original.glyphs.get(cursor))
        };
        let paragraph = source.map_or(0, |g| g.paragraph);
        let run = source
            .and_then(|g| g.run)
            .or(original.first_runs[paragraph]);
        output.push(Glyph {
            value,
            paragraph,
            run,
            kind: if value == '\n' {
                Kind::Paragraph
            } else {
                Kind::Text
            },
            original: None,
        });
    }
    let mut paragraphs = Vec::new();
    let mut used = BTreeSet::new();
    let mut source = 0;
    let mut start = 0;
    for (index, glyph) in output.iter().enumerate() {
        if glyph.kind == Kind::Paragraph {
            paragraphs.push(Node::Element(paragraph(
                source,
                &output[start..index],
                &original,
                &mut used,
                work,
            )?));
            if glyph.original.is_some() {
                source = glyph.paragraph;
            }
            start = index + 1;
        }
    }
    paragraphs.push(Node::Element(paragraph(
        source,
        &output[start..],
        &original,
        &mut used,
        work,
    )?));
    let mut insertion = None;
    let mut retained = 0;
    body.children.retain(|n| {
        if matches!(n,Node::Element(e) if e.namespace==MAIN&&local(e)=="p") {
            insertion.get_or_insert(retained);
            false
        } else {
            retained += 1;
            true
        }
    });
    let index = insertion.unwrap_or(body.children.len());
    body.children.splice(index..index, paragraphs);
    body.self_closing = false;
    Ok(true)
}
