//! Create DrawingML shapes using the existing geometry catalog and package AST.
//! Creation contracts follow Apache POI TestXSSFDrawing.testNew (Apache-2.0).
use super::super::{DrawingAnchor, DrawingCoordinates, Sheet, drawings};
use super::*;
use std::fmt::Write;
const MAIN: &str = "http://schemas.openxmlformats.org/drawingml/2006/main";
const DRAWING: &str = drawings::DRAWING;

impl Default for Drawing {
    fn default() -> Self {
        let root = "xl/drawings/drawing.xml".to_owned();
        Self {
            parts: [(
                root.clone(),
                (
                    "application/vnd.openxmlformats-officedocument.drawing+xml".to_owned(),
                    Arc::new(
                        format!(r#"<xdr:wsDr xmlns:xdr="{DRAWING}" xmlns:a="{MAIN}"/>"#)
                            .into_bytes(),
                    ),
                ),
            )]
            .into(),
            root,
        }
    }
}
impl Drawing {
    /// Append a preset shape, connector, or `textBox` without changing existing
    /// objects or related assets. Return its anchor ordinal. Invalid input or an
    /// exhausted work budget leaves the complete package unchanged.
    pub fn append_shape(
        &mut self,
        sheet: &Sheet<String>,
        preset: &str,
        text: &str,
        anchor: DrawingAnchor,
        work: &mut usize,
    ) -> Result<usize, String> {
        *work = work
            .checked_sub(text.len().saturating_mul(128).saturating_add(4096))
            .ok_or("Drawing creation exceeds its limit")?;
        let text_box = preset == "textBox";
        let geometry = if text_box { "rect" } else { preset };
        if !super::super::drawing_shape_presets()?.any(|name| name == geometry) {
            return Err("Unknown drawing preset geometry".into());
        }
        let connector = geometry == "line" || geometry.contains("Connector");
        if connector && !text.is_empty() {
            return Err("Connectors do not have text boxes".into());
        }
        if text.chars().any(
            |c| !matches!(c,'\t'|'\n'|'\r'|' '..='\u{d7ff}'|'\u{e000}'..='\u{fffd}'|'\u{10000}'..),
        ) {
            return Err("Drawing text contains an invalid XML character".into());
        }
        self.append_object(sheet, anchor, |number, bounds, xml| {
        let (shape, nv, properties) = if connector {
            ("cxnSp", "nvCxnSpPr", "cNvCxnSpPr")
        } else {
            ("sp", "nvSpPr", "cNvSpPr")
        };
        write!(xml,r#"<xdr:{shape}><xdr:{nv}><xdr:cNvPr id="{number}" name="{preset} {number}"/><xdr:{properties}{} /></xdr:{nv}><xdr:spPr><a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></a:xfrm><a:prstGeom prst="{geometry}"><a:avLst/></a:prstGeom>"#,
            if text_box {r#" txBox="1""#}else{""},(bounds[0]*9525.).round() as i64,(bounds[1]*9525.).round() as i64,(bounds[2]*9525.).round() as i64,(bounds[3]*9525.).round() as i64).unwrap();
        if text_box || connector {
            xml.push_str("<a:noFill/>");
        } else {
            xml.push_str(r#"<a:solidFill><a:srgbClr val="D9E8FC"/></a:solidFill>"#);
        }
        if text_box {
            xml.push_str("<a:ln><a:noFill/></a:ln>");
        } else {
            xml.push_str(r#"<a:ln w="12700"><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill><a:prstDash val="solid"/></a:ln>"#);
        }
        xml.push_str("</xdr:spPr>");
        if !connector {
            xml.push_str("<xdr:txBody><a:bodyPr/><a:lstStyle/>");
            for line in text.replace("\r\n", "\n").replace('\r', "\n").split('\n') {
                write!(
                    xml,
                    "<a:p><a:r><a:rPr lang=\"en-US\"/><a:t>{}</a:t></a:r></a:p>",
                    xml_escape_text(line)
                )
                .unwrap();
            }
            xml.push_str("</xdr:txBody>");
        }
        write!(xml, "</xdr:{shape}>").unwrap();
        }, work)
    }
    pub(super) fn append_object(
        &mut self,
        sheet: &Sheet<String>,
        anchor: DrawingAnchor,
        build: impl FnOnce(u32, [f64; 4], &mut String),
        work: &mut usize,
    ) -> Result<usize, String> {
        let (_, bytes) = self.parts.get(&self.root).ok_or("Missing drawing root")?;
        let mut nodes = drawings::parse(&office_xml::decode(bytes)?, work)?;
        let ordinal = drawings::walk(&nodes).filter(|e| is_anchor(e)).count();
        let number = drawings::walk(&nodes)
            .filter(|e| e.namespace == DRAWING && e.tag.rsplit(':').next() == Some("cNvPr"))
            .filter_map(|e| attr(e, "id").and_then(|v| v.parse::<u32>().ok()))
            .max()
            .unwrap_or(0)
            .checked_add(1)
            .ok_or("Too many drawing identifiers")?;
        let coordinates = DrawingCoordinates::new(
            &sheet.columns,
            &sheet.rows,
            [
                sheet.default_column_width.unwrap_or(48.),
                sheet.default_row_height.unwrap_or(12.75),
            ],
            &BTreeSet::new(),
            work,
        )?;
        let bounds = coordinates.bounds(&anchor)?;
        if bounds
            .iter()
            .any(|v| !v.is_finite() || v.abs() * 9525. >= i64::MAX as f64)
        {
            return Err("Drawing position exceeds coordinate limits".into());
        }
        let mut xml = format!(r#"<xdr:wsDr xmlns:xdr="{DRAWING}" xmlns:a="{MAIN}">"#);
        let tag = drawings::anchor_api::start_xml(anchor, &mut xml);
        build(number, bounds, &mut xml);
        write!(xml, "<xdr:clientData/></xdr:{tag}></xdr:wsDr>").unwrap();
        let mut addition = drawings::parse(&xml, work)?
            .into_iter()
            .find_map(|node| match node {
                Node::Element(element) => Some(element),
                _ => None,
            })
            .ok_or("Missing new drawing root")?;
        let Node::Element(added) = &mut addition.children[0] else {
            return Err("Missing new drawing anchor".into());
        };
        drawings::anchors::validate(added)?;
        added.attrs.extend(std::mem::take(&mut addition.attrs));
        let target = nodes
            .iter_mut()
            .find_map(|n| {
                if let Node::Element(e) = n {
                    Some(e)
                } else {
                    None
                }
            })
            .ok_or("Missing drawing root")?;
        let end = target.children.iter().position(|n|matches!(n,Node::Element(e) if e.namespace==DRAWING && e.tag.rsplit(':').next()==Some("extLst"))).unwrap_or(target.children.len());
        target
            .children
            .splice(end..end, std::mem::take(&mut addition.children));
        target.self_closing = false;
        let source = drawings::serialize(&nodes, work)?;
        self.parts
            .get_mut(&self.root)
            .expect("existing drawing root")
            .1 = Arc::new(source.into_bytes());
        Ok(ordinal)
    }
}
