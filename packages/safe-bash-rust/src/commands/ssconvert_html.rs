//! Table placement and whitespace follow Gnumeric 1.12.61 plugins/html/html_read.c
//! (GPL-2.0-or-later; see LICENSE.GNUMERIC). Resources and scripts are inert.
use super::{decoding, text, xlsx};
use crate::budget::ExecutionBudget;
use document_converter_rust::html::dom::{HtmlElement, HtmlNode, bounded_html_dom_checked};
use std::collections::BTreeMap;

pub(super) fn probe(bytes: &[u8]) -> bool {
    let prefix = String::from_utf8_lossy(&bytes[..bytes.len().min(200)]).to_ascii_lowercase();
    ["<table", "<html", "<!doctype html"]
        .iter()
        .any(|tag| prefix.contains(tag))
}

pub(in super::super) fn read(
    bytes: &[u8],
    encoding: Option<&str>,
    budget: &ExecutionBudget,
) -> Result<(Vec<xlsx::Sheet<String>>, xlsx::Workbook), String> {
    budget.check_cancelled()?;
    if bytes.len() > budget.limits.max_input_bytes {
        return Err("ssconvert: HTML input byte limit exceeded\n".into());
    }
    // Admit decoded text, DOM nodes/attributes, and cell storage before parsing.
    // Even a three-byte empty tag uses substantially more space than its source.
    let memory = budget.alloc_guard.scope();
    memory.reserve(
        bytes
            .len()
            .checked_mul(128)
            .ok_or("ssconvert: HTML memory limit exceeded\n")?,
    )?;
    let source =
        decoding::decode(bytes, encoding).map_err(|_| "ssconvert: invalid HTML encoding\n")?;
    let nodes = bounded_html_dom_checked(&source, &mut || budget.tick_loop())
        .map_err(|error| format!("ssconvert: {error}\n"))?;
    budget.check_cancelled()?;
    let mut reader = Reader {
        budget,
        memory: &memory,
        sheets: Vec::new(),
        remaining: budget.limits.max_input_bytes,
    };
    reader.search(&nodes, &mut None, &mut 0)?;
    if reader.sheets.is_empty() {
        return Err("ssconvert: HTML contains no table cells\n".into());
    }
    let mut sheet_sizes = Vec::new();
    for sheet in &reader.sheets {
        let (mut rows, mut columns) = (65536usize, 256usize);
        for &(row, column) in sheet.cells.keys() {
            budget.tick_loop()?;
            rows = rows.max(row + 1);
            columns = columns.max(column + 1);
        }
        for &[row, column, width, height] in &sheet.merges {
            budget.tick_loop()?;
            rows = rows.max(row + height);
            columns = columns.max(column + width);
        }
        sheet_sizes.push((rows.next_power_of_two(), columns.next_power_of_two()));
    }
    let properties = xlsx::Workbook {
        sheet_sizes,
        ..Default::default()
    };
    Ok((reader.sheets, properties))
}

struct Reader<'a> {
    budget: &'a ExecutionBudget,
    memory: &'a crate::budget::alloc::AllocationScope,
    sheets: Vec<xlsx::Sheet<String>>,
    remaining: usize,
}

impl Reader<'_> {
    fn sheet(
        &mut self,
        current: &mut Option<usize>,
        name: Option<String>,
    ) -> Result<usize, String> {
        if let Some(name) = &name {
            *current = None;
            for (index, sheet) in self.sheets.iter().enumerate() {
                self.budget.tick_loop()?;
                if sheet.name.eq_ignore_ascii_case(name) {
                    *current = Some(index);
                    break;
                }
            }
        }
        if let Some(index) = *current {
            return Ok(index);
        }
        self.remaining = self
            .remaining
            .checked_sub(1024)
            .ok_or("ssconvert: HTML sheet limit exceeded\n")?;
        let name = if let Some(name) = name {
            name
        } else {
            let mut n = 1;
            loop {
                let candidate = format!("Sheet{n}");
                let mut used = false;
                for sheet in &self.sheets {
                    self.budget.tick_loop()?;
                    if sheet.name.eq_ignore_ascii_case(&candidate) {
                        used = true;
                        break;
                    }
                }
                if !used {
                    break candidate;
                }
                n += 1;
            }
        };
        *current = Some(self.sheets.len());
        self.sheets.push(xlsx::Sheet {
            name,
            state: "visible",
            view: Vec::new(),
            sylk_r1c1: None,
            sylk_hide_zero: false,
            print: Default::default(),
            filter: None,
            cells: BTreeMap::new(),
            rows: BTreeMap::new(),
            columns: BTreeMap::new(),
            merges: Vec::new(),
            arrays: Vec::new(),
            comments: Vec::new(),
            style_regions: Vec::new(),
            empty_headers: true,
        });
        Ok(self.sheets.len() - 1)
    }

    fn cell(
        &mut self,
        sheet: usize,
        row: usize,
        column: usize,
        value: String,
    ) -> Result<(), String> {
        self.budget.tick_loop()?;
        if row >= 1_048_576 || column >= 16_384 {
            return Err("ssconvert: HTML sheet dimensions exceeded\n".into());
        }
        // The shared exporter materializes sparse rows. Admit that padding now,
        // before a large colspan can amplify a tiny HTML input into dense storage.
        let cells = &self.sheets[sheet].cells;
        let previous_width = cells
            .range((row, 0)..=(row, usize::MAX))
            .next_back()
            .map_or(0, |(&(_, column), _)| column + 1);
        let previous_height = cells.last_key_value().map_or(0, |(&(row, _), _)| row + 1);
        let padding = (column + 1).saturating_sub(previous_width) * std::mem::size_of::<String>()
            + (row + 1).saturating_sub(previous_height) * std::mem::size_of::<Vec<String>>();
        self.memory.reserve(padding)?;
        self.remaining = self
            .remaining
            .checked_sub(256 + value.len() + padding)
            .ok_or("ssconvert: HTML cell limit exceeded\n")?;
        let (value, format) = text::general(&value)?;
        self.sheets[sheet].cells.insert(
            (row, column),
            xlsx::TypedCell {
                value: Some(value),
                formula: None,
                openformula: None,
                formula_display: None,
                value_format: format.clone(),
                format,
                style: None,
                rich_text: None,
            },
        );
        Ok(())
    }

    fn search(
        &mut self,
        nodes: &[HtmlNode],
        current: &mut Option<usize>,
        row: &mut usize,
    ) -> Result<(), String> {
        for node in nodes {
            self.budget.tick_loop()?;
            match node {
                HtmlNode::Element(element) if element.tag == "table" => {
                    self.table(element, current, row)?
                }
                HtmlNode::Element(element)
                    if !matches!(
                        element.tag.as_str(),
                        "head" | "script" | "style" | "template"
                    ) =>
                {
                    self.search(&element.children, current, row)?
                }
                HtmlNode::Text(value) if !value.trim().is_empty() => {
                    let sheet = self.sheet(current, None)?;
                    self.cell(sheet, *row, 1, value.clone())?;
                    *row += 1;
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn table(
        &mut self,
        table: &HtmlElement,
        current: &mut Option<usize>,
        row: &mut usize,
    ) -> Result<(), String> {
        for node in &table.children {
            self.budget.tick_loop()?;
            let HtmlNode::Element(element) = node else {
                continue;
            };
            match element.tag.as_str() {
                "caption" => {
                    let mut name = String::new();
                    self.content(&element.children, &mut name)?;
                    if !name.is_empty() {
                        self.sheet(current, Some(name))?;
                    }
                }
                "thead" | "tbody" | "tfoot" => self.table(element, current, row)?,
                "tr" => {
                    let sheet = self.sheet(current, None)?;
                    self.row(element, sheet, *row)?;
                    *row += 1;
                }
                _ => {}
            }
        }
        Ok(())
    }

    fn row(&mut self, element: &HtmlElement, sheet: usize, row: usize) -> Result<(), String> {
        let mut column = 0;
        for node in &element.children {
            self.budget.tick_loop()?;
            let HtmlNode::Element(cell) = node else {
                continue;
            };
            if !matches!(cell.tag.as_str(), "td" | "th") {
                continue;
            }
            loop {
                let mut end = column;
                for &[r, c, width, height] in &self.sheets[sheet].merges {
                    self.budget.tick_loop()?;
                    if row >= r && row < r + height && column >= c && column < c + width {
                        end = end.max(c + width);
                    }
                }
                if end == column {
                    break;
                }
                column = end;
            }
            let width = span(cell, "colspan");
            let height = span(cell, "rowspan");
            if row >= 1_048_576
                || height > 1_048_576 - row
                || column >= 16_384
                || width > 16_384 - column
            {
                return Err("ssconvert: HTML sheet dimensions exceeded\n".into());
            }
            let mut value = String::new();
            self.content(&cell.children, &mut value)?;
            if value.ends_with(char::is_whitespace) {
                value.pop();
            }
            if !value.is_empty() {
                self.cell(sheet, row, column, value)?;
            }
            if width > 1 || height > 1 {
                let mut overlap = false;
                for &[r, c, w, h] in &self.sheets[sheet].merges {
                    self.budget.tick_loop()?;
                    overlap |=
                        r < row + height && row < r + h && c < column + width && column < c + w;
                }
                if !overlap {
                    self.remaining = self
                        .remaining
                        .checked_sub(64)
                        .ok_or("ssconvert: HTML merge limit exceeded\n")?;
                    self.sheets[sheet].merges.push([row, column, width, height]);
                }
            }
            column += width;
        }
        Ok(())
    }

    fn content(&mut self, nodes: &[HtmlNode], text: &mut String) -> Result<(), String> {
        for node in nodes {
            self.budget.tick_loop()?;
            match node {
                HtmlNode::Text(value) => {
                    let mut chars = value.chars().peekable();
                    let mut leading = None;
                    while chars.peek().is_some_and(|c| c.is_whitespace()) {
                        leading = chars.next();
                    }
                    if let Some(space) = leading
                        && !text.is_empty()
                        && !text.ends_with(char::is_whitespace)
                    {
                        text.push(space);
                    }
                    for (index, c) in chars.enumerate() {
                        if index % 4096 == 0 {
                            self.budget.check_cancelled()?;
                        }
                        if !c.is_whitespace()
                            || (!text.is_empty() && !text.ends_with(char::is_whitespace))
                        {
                            text.push(c);
                        }
                    }
                }
                HtmlNode::Element(element) if element.tag == "table" => {
                    let mut nested = None;
                    self.table(element, &mut nested, &mut 0)?;
                    if let Some(sheet) = nested {
                        let name = &self.sheets[sheet].name;
                        text.push_str("[see sheet ");
                        if name.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
                            text.push_str(name);
                        } else {
                            text.push('\'');
                            text.push_str(&name.replace('\'', "''"));
                            text.push('\'');
                        }
                        text.push(']');
                    }
                }
                HtmlNode::Element(element)
                    if !matches!(element.tag.as_str(), "script" | "style" | "template") =>
                {
                    self.content(&element.children, text)?
                }
                _ => {}
            }
        }
        Ok(())
    }
}

fn span(element: &HtmlElement, name: &str) -> usize {
    let Some((_, value)) = element
        .attrs
        .iter()
        .find(|(key, _)| key.eq_ignore_ascii_case(name))
    else {
        return 1;
    };
    let value = value.trim_start();
    let value = value.strip_prefix('+').unwrap_or(value);
    let end = value.bytes().take_while(u8::is_ascii_digit).count();
    value[..end]
        .parse::<i32>()
        .ok()
        .filter(|n| *n > 0)
        .unwrap_or(1) as usize
}
