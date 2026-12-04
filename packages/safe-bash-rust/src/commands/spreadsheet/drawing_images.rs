//! Embedded picture authoring. Reuses native raster decoders and the DrawingML
//! package AST; equivalent picture bytes share a media part and relationship.
use super::super::{DrawingAnchor, Sheet, drawings};
use super::*;
pub use crate::commands::archive::drawing_image_data::DrawingImage;
use std::fmt::Write;
const REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PACKAGE_REL: &str = "http://schemas.openxmlformats.org/package/2006/relationships";

fn pay(work: &mut usize, amount: usize) -> Result<(), String> {
    *work = work
        .checked_sub(amount)
        .ok_or("Drawing image exceeds its limit")?;
    Ok(())
}
impl Drawing {
    /// Append an embedded picture atomically, retaining existing objects/assets.
    /// The returned ordinal identifies its new anchor. Alternate text is stored
    /// in DrawingML and remains part of the Excel file.
    pub fn append_image(
        &mut self,
        sheet: &Sheet<String>,
        image: &DrawingImage,
        alt_text: &str,
        anchor: DrawingAnchor,
        work: &mut usize,
    ) -> Result<usize, String> {
        pay(
            work,
            self.parts
                .len()
                .saturating_mul(128)
                .saturating_add(alt_text.len().saturating_mul(16))
                .saturating_add(4096),
        )?;
        if alt_text.chars().any(
            |c| !matches!(c,'\t'|'\n'|'\r'|' '..='\u{d7ff}'|'\u{e000}'..='\u{fffd}'|'\u{10000}'..),
        ) {
            return Err("Image description contains an invalid XML character".into());
        }
        let mut next = self.clone();
        let mut part = None;
        for (path, (kind, bytes)) in &next.parts {
            if kind == image.kind && bytes.len() == image.bytes.len() {
                pay(work, bytes.len())?;
                if bytes == &image.bytes {
                    part = Some(path.clone());
                    break;
                }
            }
        }
        let part = if let Some(part) = part {
            part
        } else {
            let mut n = 1usize;
            let name = loop {
                pay(work, 64)?;
                let name = format!("xl/media/image{n}.{}", image.extension);
                if !next.parts.contains_key(&name) {
                    break name;
                }
                n = n.checked_add(1).ok_or("Too many drawing images")?;
            };
            next.parts
                .insert(name.clone(), (image.kind.into(), image.bytes.clone()));
            name
        };
        let path = rel_path(&next.root);
        let mut nodes = if let Some((_, bytes)) = next.parts.get(&path) {
            drawings::parse(&office_xml::decode(bytes)?, work)?
        } else {
            drawings::parse(&format!(r#"<Relationships xmlns="{PACKAGE_REL}"/>"#), work)?
        };
        let root = nodes
            .iter_mut()
            .find_map(|node| {
                if let Node::Element(e) = node {
                    Some(e)
                } else {
                    None
                }
            })
            .ok_or("Missing drawing relationships")?;
        let existing = children(root)
            .find(|e| {
                attr(e, "Type") == Some(&format!("{REL}/image"))
                    && attr(e, "TargetMode") != Some("External")
                    && attr(e, "Target").is_some_and(|v| resolve(&next.root, v) == part)
            })
            .and_then(|e| attr(e, "Id"))
            .map(str::to_owned);
        let id = if let Some(id) = existing {
            id
        } else {
            let ids: BTreeSet<_> = children(root).filter_map(|e| attr(e, "Id")).collect();
            let mut n = 1usize;
            let id = loop {
                pay(work, 32)?;
                let id = format!("rId{n}");
                if !ids.contains(id.as_str()) {
                    break id;
                }
                n = n.checked_add(1).ok_or("Too many drawing relationships")?;
            };
            root.children.push(Node::Element(Element {
                tag: "Relationship".into(),
                namespace: PACKAGE_REL.into(),
                attrs: vec![
                    ("xmlns".into(), PACKAGE_REL.into()),
                    ("Id".into(), id.clone()),
                    ("Type".into(), format!("{REL}/image")),
                    ("Target".into(), format!("/{part}")),
                ],
                children: Vec::new(),
                self_closing: true,
            }));
            root.self_closing = false;
            id
        };
        let relationships = drawings::serialize(&nodes, work)?;
        next.parts.insert(
            path,
            (
                "application/vnd.openxmlformats-package.relationships+xml".into(),
                Arc::new(relationships.into_bytes()),
            ),
        );
        let ordinal=next.append_object(sheet,anchor,|number,bounds,xml|{
            let escape=crate::commands::structured::xml::Escaping::Unicode;
            let description=escape.escape(alt_text,true);
            let id=escape.escape(&id,true);
            write!(xml,r#"<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="{number}" name="Picture {number}" descr="{description}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip xmlns:r="{REL}" r:embed="{id}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="{}" y="{}"/><a:ext cx="{}" cy="{}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>"#,(bounds[0]*9525.).round() as i64,(bounds[1]*9525.).round() as i64,(bounds[2]*9525.).round() as i64,(bounds[3]*9525.).round() as i64).unwrap();
        },work)?;
        *self = next;
        Ok(ordinal)
    }
}
