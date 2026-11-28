//! Preserve authored Excel scenario inputs without applying them to active cells.
use super::{LIMIT, xml_attribute as attr, xml_elements as elements, xml_escape_text};
use crate::commands::structured::xml;
use std::fmt::Write;

// Keep optional XML attributes as authored, including omitted defaults and
// numeric/text input values. Scenario selection belongs to the spreadsheet client.
pub struct Scenarios {
    pub current: Option<String>,
    pub show: Option<String>,
    pub sqref: Option<String>,
    pub scenarios: Vec<Scenario>,
}
pub struct Scenario {
    pub name: String,
    pub count: Option<String>,
    pub locked: Option<String>,
    pub hidden: Option<String>,
    pub user: Option<String>,
    pub comment: Option<String>,
    pub input_cells: Vec<ScenarioInput>,
}
pub struct ScenarioInput {
    pub reference: String,
    pub value: Option<String>,
    pub number_format: Option<String>,
    pub deleted: Option<String>,
    pub undone: Option<String>,
}

fn property(el: &xml::Element, key: &str, work: &mut usize) -> Result<Option<String>, String> {
    *work = work
        .checked_sub(attr(el, key).map_or(0, str::len).saturating_add(64))
        .ok_or(LIMIT)?;
    Ok(attr(el, key).map(str::to_owned))
}

pub(super) fn read(nodes: &[xml::Node], work: &mut usize) -> Result<Option<Scenarios>, String> {
    let Some(root) = elements(nodes, "worksheet").first().copied() else {
        return Ok(None);
    };
    let Some(el) = root.children.iter().find_map(|node| match node {
        xml::Node::Element(el) if el.tag.rsplit(':').next() == Some("scenarios") => Some(el),
        _ => None,
    }) else {
        return Ok(None);
    };
    let mut result = Scenarios {
        current: property(el, "current", work)?,
        show: property(el, "show", work)?,
        sqref: property(el, "sqref", work)?,
        scenarios: Vec::new(),
    };
    for el in elements(&el.children, "scenario") {
        let mut scenario = Scenario {
            name: property(el, "name", work)?.ok_or("Missing XLSX scenario name")?,
            count: property(el, "count", work)?,
            locked: property(el, "locked", work)?,
            hidden: property(el, "hidden", work)?,
            user: property(el, "user", work)?,
            comment: property(el, "comment", work)?,
            input_cells: Vec::new(),
        };
        for input in elements(&el.children, "inputCells") {
            scenario.input_cells.push(ScenarioInput {
                reference: property(input, "r", work)?.ok_or("Missing XLSX scenario input cell")?,
                value: property(input, "val", work)?,
                number_format: property(input, "numFmtId", work)?,
                deleted: property(input, "deleted", work)?,
                undone: property(input, "undone", work)?,
            });
        }
        result.scenarios.push(scenario);
    }
    Ok(Some(result))
}

fn attributes(xml: &mut String, values: &[(&str, Option<&str>)], work: &mut usize) -> Option<()> {
    for &(name, value) in values {
        *work = work.checked_sub(64)?;
        if let Some(value) = value {
            *work = work.checked_sub(value.len().checked_mul(6)?)?;
            let escaped = xml_escape_text(value)
                .replace('\t', "&#9;")
                .replace('\n', "&#10;")
                .replace('\r', "&#13;");
            write!(xml, " {name}=\"{escaped}\"").ok()?;
        }
    }
    Some(())
}

pub(super) fn write(source: Option<&Scenarios>, work: &mut usize) -> Option<String> {
    let Some(source) = source else {
        return Some(String::new());
    };
    let mut xml = String::from("<scenarios");
    attributes(
        &mut xml,
        &[
            ("current", source.current.as_deref()),
            ("show", source.show.as_deref()),
            ("sqref", source.sqref.as_deref()),
        ],
        work,
    )?;
    xml.push('>');
    for scenario in &source.scenarios {
        xml.push_str("<scenario");
        attributes(
            &mut xml,
            &[
                ("name", Some(&scenario.name)),
                ("count", scenario.count.as_deref()),
                ("locked", scenario.locked.as_deref()),
                ("hidden", scenario.hidden.as_deref()),
                ("user", scenario.user.as_deref()),
                ("comment", scenario.comment.as_deref()),
            ],
            work,
        )?;
        xml.push('>');
        for input in &scenario.input_cells {
            xml.push_str("<inputCells");
            attributes(
                &mut xml,
                &[
                    ("r", Some(&input.reference)),
                    ("val", input.value.as_deref()),
                    ("numFmtId", input.number_format.as_deref()),
                    ("deleted", input.deleted.as_deref()),
                    ("undone", input.undone.as_deref()),
                ],
                work,
            )?;
            xml.push_str("/>");
        }
        xml.push_str("</scenario>");
    }
    xml.push_str("</scenarios>");
    Some(xml)
}
