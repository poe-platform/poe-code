#[path = "pdf_svg_pattern.rs"]
mod pattern;
#[path = "pdf_svg_gradient.rs"]
mod gradient;
#[path = "pdf_svg_matrix.rs"]
mod matrix;
#[path = "pdf_svg_filter.rs"]
mod filter;
#[path = "pdf_svg_composite.rs"]
mod composite;
#[path = "pdf_svg_morphology.rs"]
mod morphology;
#[path = "pdf_svg_transfer.rs"]
mod transfer;
#[path = "pdf_svg_opacity.rs"]
mod opacity;
#[path = "pdf_svg_path.rs"]
mod path;
#[path = "pdf_svg_bounds.rs"]
mod bounds;
#[path = "pdf_svg_mask.rs"]
mod mask;
#[path = "pdf_svg_clip.rs"]
mod clip;
#[path = "pdf_svg_image.rs"]
mod image;
#[path = "pdf_svg_text.rs"]
mod text;
#[path = "pdf_svg_style.rs"]
mod style;
use super::super::{
    SvgChild, SvgEl, parse_color, parse_svg_length_px, parse_svg_xml_impl, svg_format_num,
    svg_numbers, xml_unescape_str,
};
use super::{
    PageSource, RasterBackend, RasterOptions,
    pdf_copy::write_objects,
};
use std::collections::BTreeMap;
const K: f64 = 0.5522847498;
fn num(n: f64) -> String {
    svg_format_num(n, 6)
}
fn op(n: &[f64], op: &str) -> String {
    format!(
        "{} {op}",
        n.iter().map(|&v| num(v)).collect::<Vec<_>>().join(" ")
    )
}
fn color(name: &str, operator: &str) -> Result<String, String> {
    let rgba = match name.trim().to_ascii_lowercase().as_str() {
        "gray" | "grey" => [128, 128, 128, 255],
        _ => parse_color(name)?,
    };
    Ok(op(
        &rgba[..3]
            .iter()
            .map(|&b| f64::from(b) / 255.)
            .collect::<Vec<_>>(),
        operator,
    ))
}
// SVG paint opacity is inherited, but is not multiplied by its ancestors.
// Color alpha and the selected paint's opacity are multiplied exactly once.
fn paint_alpha(
    attrs: &BTreeMap<String, String>,
    fill: Option<&str>,
    stroke: Option<&str>,
    states: &mut Vec<[f64; 2]>,
    ops: &mut Vec<String>,
    work: &mut usize,
) -> Result<(), String> {
    let mut alpha = [1.; 2];
    for (index, (key, paint)) in [("fill-opacity", fill), ("stroke-opacity", stroke)]
        .into_iter()
        .enumerate()
    {
        let Some(paint) = paint else {
            continue;
        };
        alpha[index] = opacity::value(attrs, key)? * f64::from(parse_color(paint)?[3]) / 255.;
    }
    opacity::paint(alpha, states, ops, work)
}

pub(in crate::commands::archive) fn render_svg(
    source: &str,
    format: &str,
    limit: usize,
) -> Result<Vec<u8>, String> {
    let mut work = limit;
    let mut root = parse_svg_xml_impl(source, false, 10_000, 128)?;
    style::apply(&mut root, &mut work)?;
    let root_local = root.name.rsplit(':').next().unwrap_or(&root.name);
    if root_local != "svg" {
        return Err("Expected SVG document".to_string());
    }
    let root_attrs: BTreeMap<String, String> = root
        .attrs
        .iter()
        .map(|(k, v)| {
            (
                k.rsplit(':').next().unwrap_or(k).to_string(),
                xml_unescape_str(v),
            )
        })
        .collect();
    let vbox = if let Some(vb) = root_attrs.get("viewBox") {
        let nums = svg_numbers(vb)?;
        if nums.len() != 4 || nums[2] <= 0.0 || nums[3] <= 0.0 {
            return Err("Invalid SVG viewBox".to_string());
        }
        Some(nums)
    } else {
        None
    };
    let width = parse_svg_length_px(
        root_attrs.get("width").map(|s| s.as_str()),
        vbox.as_ref().map(|b| b[2]).unwrap_or(300.0),
    )?;
    let height = parse_svg_length_px(
        root_attrs.get("height").map(|s| s.as_str()),
        vbox.as_ref().map(|b| b[3]).unwrap_or(150.0),
    )?;
    let pixels = width.ceil() * height.ceil();
    if !(width > 0.0 && height > 0.0) || !pixels.is_finite() || pixels > 16_000_000.0 {
        return Err("SVG pixel limit exceeded".to_string());
    }

    fn paint_pattern(
        pattern: pattern::Pattern<'_>,
        fonts: &mut text::Fonts,
        images: &mut Vec<super::pdf_image::Image>,
        masks: &mut Vec<mask::Mask>,
        groups: &mut Vec<opacity::Group>,
        gradients: &mut Vec<gradient::Gradient>,
        states: &mut Vec<[f64; 2]>,
        active: &mut Vec<*const SvgEl>,
        definitions: &BTreeMap<String, &SvgEl>,
        work: &mut usize,
        limit: usize,
        depth: usize,
    ) -> Result<Vec<String>, String> {
        let pointer = pattern.source as *const SvgEl;
        if active.contains(&pointer) {
            return Err("Cyclic SVG pattern content".into());
        }
        if active.len() >= 32 {
            return Err("SVG pattern nesting exceeds limit".into());
        }
        active.push(pointer);
        let [x, y, w, h] = pattern.tile;
        let tile_bounds = [0., 0., w, h];
        let mut tile = vec!["0 J".into(), "0 j".into(), "4 M".into(), "[] 0 d".into()];
        tile.extend(pattern.content_transform);
        if let Some(clip) = opacity::clip(&tile, tile_bounds)? {
            for child in &pattern.content.children {
                if let SvgChild::El(child) = child {
                    visit(
                        child,
                        &BTreeMap::new(),
                        false,
                        &mut tile,
                        fonts,
                        images,
                        masks,
                        groups,
                        gradients,
                        clip,
                        states,
                        active,
                        pattern.viewport,
                        definitions,
                        work,
                        limit,
                        depth + 1,
                    )?;
                }
            }
        }
        active.pop();
        let index = groups.len();
        groups.push(opacity::Group {
            bounds: tile_bounds,
            content: tile,
            opacity: None,
        });
        let mut content = pattern.transform;
        for row in pattern.rows {
            for column in pattern.columns.clone() {
                content.extend([
                    "q".into(),
                    op(
                        &[1., 0., 0., 1., x + column as f64 * w, y + row as f64 * h],
                        "cm",
                    ),
                    format!("/O{index} Do"),
                    "Q".into(),
                ]);
            }
        }
        Ok(content)
    }

    fn paint_path(
        path: Vec<String>,
        a: &BTreeMap<String, String>,
        local_name: &str,
        stroke_style: std::ops::Range<usize>,
        ops: &mut Vec<String>,
        fonts: &mut text::Fonts,
        images: &mut Vec<super::pdf_image::Image>,
        masks: &mut Vec<mask::Mask>,
        groups: &mut Vec<opacity::Group>,
        gradients: &mut Vec<gradient::Gradient>,
        child_clip: [f64; 4],
        states: &mut Vec<[f64; 2]>,
        active: &mut Vec<*const SvgEl>,
        viewport: [f64; 2],
        definitions: &BTreeMap<String, &SvgEl>,
        work: &mut usize,
        limit: usize,
        depth: usize,
    ) -> Result<(), String> {
        let n = |key, fallback| number(a, viewport, key, fallback);

        let fill = a.get("fill").map_or("black", String::as_str);
        let stroke = a.get("stroke").map_or("none", String::as_str);
        let f = fill != "none" && local_name != "line";
        let s = stroke != "none";
        if (f && fill.trim_start().starts_with("url("))
            || (s && stroke.trim_start().starts_with("url("))
        {
            let object = bounds::path(&path, [1., 0., 0., 1., 0., 0.])?
                .ok_or("Missing SVG gradient geometry")?;
            let width = n("stroke-width", 1.)?;
            if width < 0. {
                return Err("Negative SVG stroke width".into());
            }
            for (is_stroke, paint) in [(false, fill), (true, stroke)] {
                if (is_stroke && (!s || width == 0.)) || (!is_stroke && !f) {
                    continue;
                }
                ops.push("q".into());
                ops.push(op(&[width], "w"));
                let command = if is_stroke {
                    "S"
                } else if a.get("fill-rule").is_some_and(|v| v == "evenodd") {
                    "f*"
                } else {
                    "f"
                };
                if paint.trim_start().starts_with("url(") {
                    let outset = if is_stroke {
                        let mut reach = if a.get("stroke-linejoin").is_none_or(|v| v == "miter") {
                            n("stroke-miterlimit", 4.)?
                        } else { 1. };
                        if a.get("stroke-linecap").is_some_and(|v| v == "square") {
                            reach = reach.max(std::f64::consts::SQRT_2);
                        }
                        width * reach / 2. + 1.
                    } else { 0. };
                    let region = [
                        (object[0] - outset).max(child_clip[0]),
                        (object[1] - outset).max(child_clip[1]),
                        (object[2] + outset).min(child_clip[2]),
                        (object[3] + outset).min(child_clip[3]),
                    ];
                    if region[2] > region[0] && region[3] > region[1] {
                        let definition = mask::reference(paint, definitions, "paint")?;
                        let content = if definition.name.rsplit(':').next() == Some("pattern") {
                            if let Some(pattern) = pattern::Pattern::read(
                                definition,
                                definitions,
                                viewport,
                                object,
                                region,
                                work,
                            )? {
                                Some(paint_pattern(
                                    pattern,
                                    fonts,
                                    images,
                                    masks,
                                    groups,
                                    gradients,
                                    states,
                                    active,
                                    definitions,
                                    work,
                                    limit,
                                    depth,
                                )?)
                            } else {
                                None
                            }
                        } else if let Some(paint) = gradient::Gradient::read(
                            paint,
                            definitions,
                            viewport,
                            object,
                            region,
                            work,
                        )? {
                            let index = gradients.len();
                            gradients.push(paint);
                            Some(vec![format!("/GR{index} Do")])
                        } else {
                            None
                        };
                        if let Some(mut content) = content {
                            opacity::finish(
                                &mut content,
                                0,
                                region,
                                opacity::value(
                                    a,
                                    if is_stroke {
                                        "stroke-opacity"
                                    } else {
                                        "fill-opacity"
                                    },
                                )?,
                                groups,
                                work,
                            )?;
                            if is_stroke {
                                let mut mask = vec!["1 1 1 RG".into(), op(&[width], "w")];
                                // PDF soft-mask groups need their own stroke state;
                                // relying on the caller loses caps, joins and dashes in PDFium.
                                for line in &ops[stroke_style.clone()] {
                                    *work = work
                                        .checked_sub(line.len() + 24)
                                        .ok_or("SVG gradient strokes exceed limit")?;
                                    mask.push(line.clone());
                                }
                                for line in &path {
                                    *work = work
                                        .checked_sub(line.len() + 24)
                                        .ok_or("SVG gradient paths exceed limit")?;
                                    mask.push(line.clone());
                                }
                                mask.push("S".into());
                                let id = masks.len();
                                masks.push(mask::Mask {
                                    bounds: region,
                                    content,
                                    mask,
                                    alpha: true,
                                });
                                ops.extend([format!("/MS{id} gs"), format!("/M{id} Do")]);
                            } else {
                                for line in &path {
                                    *work = work
                                        .checked_sub(line.len() + 24)
                                        .ok_or("SVG gradient paths exceed limit")?;
                                    ops.push(line.clone());
                                }
                                ops.push(if command == "f*" { "W* n" } else { "W n" }.into());
                                ops.extend(content);
                            }
                        }
                    }
                } else {
                    paint_alpha(
                        a,
                        (!is_stroke).then_some(paint),
                        is_stroke.then_some(paint),
                        states,
                        ops,
                        work,
                    )?;
                    ops.push(color(paint, if is_stroke { "RG" } else { "rg" })?);
                    for line in &path {
                        *work = work
                            .checked_sub(line.len() + 24)
                            .ok_or("SVG gradient paths exceed limit")?;
                        ops.push(line.clone());
                    }
                    ops.push(command.into());
                }
                ops.push("Q".into());
            }
        } else if f || s {
            ops.push("q".into());
            paint_alpha(a, f.then_some(fill), s.then_some(stroke), states, ops, work)?;
            if f {
                ops.push(color(fill, "rg")?);
            }
            if s {
                ops.push(color(stroke, "RG")?);
            }
            ops.push(op(&[n("stroke-width", 1.)?], "w"));
            let fill_op = if a.get("fill-rule").is_some_and(|v| v == "evenodd") {
                "f*"
            } else {
                "f"
            };
            if f && s {
                // PDF's combined B operation knocks out the fill under the
                // stroke. SVG composites the two paints independently.
                for command in &path {
                    *work = work
                        .checked_sub(command.len().saturating_add(24))
                        .ok_or("SVG paint exceeds limit")?;
                    ops.push(command.clone());
                }
                ops.push(fill_op.into());
            }
            ops.extend(path);
            ops.push(if s { "S" } else { fill_op }.into());
            ops.push("Q".into());
        }
        Ok(())
    }

    fn visit(
        node: &SvgEl,
        inherited: &BTreeMap<String, String>,
        is_root: bool,
        ops: &mut Vec<String>,
        fonts: &mut text::Fonts,
        images: &mut Vec<super::pdf_image::Image>,
        masks: &mut Vec<mask::Mask>,
        groups: &mut Vec<opacity::Group>,
        gradients: &mut Vec<gradient::Gradient>,
        page_clip: [f64; 4],
        states: &mut Vec<[f64; 2]>,
        active: &mut Vec<*const SvgEl>,
        viewport: [f64; 2],
        definitions: &BTreeMap<String, &SvgEl>,
        work: &mut usize,
        limit: usize,
        depth: usize,
    ) -> Result<(), String> {
        *work = work.checked_sub(256).ok_or("SVG references exceed limit")?;
        if depth > 128 {
            return Err("SVG document nesting exceeds limit".into());
        }
        let local_name = node.name.rsplit(':').next().unwrap_or(&node.name);
        let own = attributes(node);
        let mut a = inherited.clone();
        a.extend(own.clone());
        if a.get("display").map(|s| s.as_str()) == Some("none")
            || a.get("visibility").map(|s| s.as_str()) == Some("hidden")
                && !matches!(local_name, "svg" | "g" | "a" | "text")
        {
            return Ok(());
        }
        if matches!(
            local_name,
            "defs" | "clipPath" | "mask" | "filter" | "title" | "desc" | "metadata" | "linearGradient" | "radialGradient" | "pattern" | "stop"
        ) {
            return Ok(());
        }
        // Empty containers have no paint or effect region to render.
        if matches!(local_name, "g" | "a")
            && !node.children.iter().any(|child| matches!(child, SvgChild::El(_)))
        {
            return Ok(());
        }
        let alpha = opacity::value(&a, "opacity")?;
        if alpha == 0. { return Ok(()); }
        let start = ops.len();
        if let Some(source) = a.get("mask").filter(|v| !v.is_empty() && *v != "none") {
            let definition = mask::reference(source, definitions, "mask")?;
            let attrs = attributes(definition);
            if attrs.get("color-interpolation").is_some_and(|v| v != "sRGB") {
                return Err("Unsupported SVG mask color interpolation".into());
            }
            let mut target = node.clone();
            target.attrs.retain(|(key,_)| key != "mask" && key != "transform" && key != "opacity");
            let object = attrs.get("maskUnits").is_none_or(|v| v == "objectBoundingBox")
                || attrs.get("maskContentUnits").is_some_and(|v| v == "objectBoundingBox");
            let bbox = if object { bounds::node(&target, viewport, definitions, fonts, work)? } else { None };
            let Some(region) = mask::region(&attrs, "maskUnits", bbox, viewport)? else { return Ok(()); };
            let mut transform = Vec::new();
            if let Some(tf) = own.get("transform") { transforms(tf, &mut transform)?; }
            let Some(mask_clip) = opacity::clip(&transform, page_clip)? else { return Ok(()); };
            let mut content = Vec::new();
            visit(&target, inherited, is_root, &mut content, fonts, images, masks, groups, gradients, mask_clip, states, active, viewport, definitions, work, limit, depth+1)?;
            let mut mask_ops = Vec::new();
            match attrs.get("maskContentUnits").map(String::as_str) {
                None | Some("userSpaceOnUse") => {},
                Some("objectBoundingBox") => {
                    let Some(b) = bbox else { return Ok(()); };
                    mask_ops.push(op(&[b[2]-b[0],0.,0.,b[3]-b[1],b[0],b[1]],"cm"));
                },
                _ => return Err("Unsupported SVG maskContentUnits".into()),
            }
            let first_image = images.len();
            let first_mask = masks.len();
            let first_group = groups.len();
            let first_gradient = gradients.len();
            let Some(group_clip) = opacity::clip(&mask_ops, mask_clip)? else { return Ok(()); };
            let reference=definition as *const SvgEl;
            if active.contains(&reference) {return Err("Cyclic SVG mask reference".into());}
            if active.len()>=32 {return Err("SVG mask nesting exceeds limit".into());}
            active.push(reference);
            let mut group=definition.clone();
            group.name="g".into();
            group.attrs.retain(|(k,_)|!matches!(k.as_str(),"id"|"transform"|"maskUnits"|"maskContentUnits"|"x"|"y"|"width"|"height"|"mask-type"|"color-interpolation"));
            visit(&group, &BTreeMap::new(), false, &mut mask_ops, fonts, images, masks, groups, gradients, group_clip, states, active, viewport, definitions, work, limit, depth+1)?;
            active.pop();
            let mask_alpha = attrs.get("mask-type").is_some_and(|v| v == "alpha");
            if !mask_alpha {
                mask::grayscale(&mut mask_ops)?;
                opacity::grayscale(&mut groups[first_group..])?;
                gradient::grayscale(&mut gradients[first_gradient..]);
                for nested in &mut masks[first_mask..] {
                    mask::grayscale(&mut nested.content)?;
                    mask::grayscale(&mut nested.mask)?;
                }
                // SVG data images are decoded into RGB planes before admission.
                for image in &mut images[first_image..] {
                    for pixel in image.bytes.as_chunks_mut::<3>().0 {
                        let gray=(0.2126*f64::from(pixel[0])+0.7152*f64::from(pixel[1])+0.0722*f64::from(pixel[2])).round() as u8;
                        pixel.fill(gray);
                    }
                }
            }
            let index = masks.len();
            masks.push(mask::Mask { bounds: region, content, mask: mask_ops, alpha: mask_alpha });
            ops.push("q".into());
            if let Some(tf) = own.get("transform") { transforms(tf, ops)?; }
            ops.extend([format!("/MS{index} gs"), format!("/M{index} Do"), "Q".into()]);
            opacity::finish(ops, start, page_clip, alpha, groups, work)?;
            return Ok(());
        }
        if let Some(source) = a.get("filter").filter(|v| !v.is_empty() && *v != "none") {
            let definition = mask::reference(source, definitions, "filter")?;
            let children: Vec<_> = definition.children.iter().filter_map(|c| if let SvgChild::El(n)=c { Some(n) } else { None })
                .filter(|n| !matches!(n.name.rsplit(':').next(),Some("title"|"desc"|"metadata"))).collect();
            if children.len()!=1 || children[0].name.rsplit(':').next()!=Some("feFlood") {
                let mut target=node.clone();
                target.attrs.retain(|(k,_)|!matches!(k.as_str(),"filter"|"transform"|"opacity"|"clip-path"));
                let bbox=bounds::node(&target,viewport,definitions,fonts,work)?;
                let attrs=attributes(definition);
                let Some(region)=mask::region(&attrs,"filterUnits",bbox,viewport)? else {return Ok(());};
                if !children.is_empty() && children.iter().all(|n| n.name.rsplit(':').next()==Some("feOffset")) {
                    let effect=filter::Offset::read(&attrs,&children,bbox,viewport,region,work)?;
                    let Some(b)=effect.clip else {return Ok(());};
                    let mut transform=Vec::new();
                    if let Some(tf)=own.get("transform"){transforms(tf,&mut transform)?;}
                    let translation=op(&[1.,0.,0.,1.,effect.delta[0],effect.delta[1]],"cm");
                    transform.push(translation.clone());
                    let Some(source_clip)=opacity::clip(&transform,page_clip)? else {return Ok(());};
                    let mut content=Vec::new();
                    visit(&target,inherited,is_root,&mut content,fonts,images,masks,groups,gradients,source_clip,states,active,viewport,definitions,work,limit,depth+1)?;
                    ops.push("q".into());
                    if let Some(tf)=own.get("transform"){transforms(tf,ops)?;}
                    if let Some(source)=a.get("clip-path").filter(|v|!v.is_empty()&&*v!="none") {
                        clip::apply(source,definitions,viewport,ops,work)?;
                    }
                    ops.extend([op(&[b[0],b[1],b[2]-b[0],b[3]-b[1]],"re"),"W n".into(),translation]);
                    if effect.source_alpha {
                        let index=masks.len();
                        masks.push(mask::Mask { bounds: source_clip, mask: content, alpha: true,
                            content: vec!["0 0 0 rg".into(),op(&[source_clip[0],source_clip[1],source_clip[2]-source_clip[0],source_clip[3]-source_clip[1]],"re"),"f".into()] });
                        ops.extend([format!("/MS{index} gs"),format!("/M{index} Do")]);
                    } else {
                        ops.extend(content);
                    }
                    ops.push("Q".into());
                    opacity::finish(ops,start,page_clip,alpha,groups,work)?;
                    return Ok(());
                }
                let transfers=if !children.is_empty() && children.iter().all(|n| n.name.rsplit(':').next()==Some("feComponentTransfer")) {
                    Some(transfer::read(&attrs,&children,bbox,viewport,region,work)?)
                } else {None};
                let morphology=!children.is_empty() && children.iter().all(|n| n.name.rsplit(':').next()==Some("feMorphology"));
                let composites=if !children.is_empty() && children.iter().all(|n| matches!(n.name.rsplit(':').next(),Some("feFlood"|"feComposite"|"feBlend"))) {
                    Some(composite::read(&attrs,&children,bbox,viewport,region,work)?)
                } else {None};
                let effect=if transfers.is_none() && !morphology && composites.is_none() {Some(filter::Filter::read(&attrs,&children,bbox,viewport,region,work)?)} else {None};
                // Morphology rounds radii on the CSS pixel grid. Other filters
                // retain their half-pixel surface for convolution and color work.
                let scale=if morphology {1.} else {2.};
                let b=[(region[0]*scale).floor()/scale,(region[1]*scale).floor()/scale,
                    (region[2]*scale).ceil()/scale,(region[3]*scale).ceil()/scale];
                let size=[b[2]-b[0],b[3]-b[1]];
                filter::surface(size,work)?;
                let mut content=vec!["q".into(),op(&[0.75,0.,0.,-0.75,-b[0]*0.75,b[3]*0.75],"cm"),
                    op(&[region[0],region[1],region[2]-region[0],region[3]-region[1]],"re"),"W n".into()];
                let mut local_fonts=text::Fonts::default();
                let (mut local_images,mut local_masks,mut local_groups,mut local_gradients,mut local_states)=(Vec::new(),Vec::new(),Vec::new(),Vec::new(),Vec::new());
                visit(&target,inherited,is_root,&mut content,&mut local_fonts,&mut local_images,&mut local_masks,&mut local_groups,&mut local_gradients,b,&mut local_states,active,viewport,definitions,work,limit,depth+1)?;
                content.push("Q".into());
                let pdf=document(content,local_fonts,local_images,local_masks,local_groups,local_gradients,local_states,
                    size.map(|n|n*0.75),work,limit)?;
                let png=rasterize(&pdf,96.*scale,limit)?;
                let mut raster=super::super::png_pixels::Raster::from(
                    terminal_png_rust::png::decode(&png,limit).map_err(str::to_owned)?);
                if let Some(transfers)=transfers {transfer::apply(&transfers,&mut raster,b,region,work)?;}
                if let Some(composites)=composites {composite::apply(&composites,&mut raster,b,region,work)?;}
                if let Some(effect)=effect {effect.apply(&mut raster,[b[0],b[1]],work)?;}
                if morphology {morphology::apply(&attrs,&children,bbox,viewport,region,b,&mut raster,work)?;}
                let index=images.len();
                images.push(super::pdf_image::Image::from_raster(raster));
                ops.push("q".into());
                if let Some(tf)=own.get("transform"){transforms(tf,ops)?;}
                if let Some(source)=a.get("clip-path").filter(|v|!v.is_empty()&&*v!="none") {
                    clip::apply(source,definitions,viewport,ops,work)?;
                }
                ops.extend([op(&[region[0],region[1],region[2]-region[0],region[3]-region[1]],"re"),"W n".into(),
                    op(&[size[0],0.,0.,-size[1],b[0],b[3]],"cm"),format!("/Im{index} Do"),"Q".into()]);
                opacity::finish(ops,start,page_clip,alpha,groups,work)?;
                return Ok(());
            }
            let flood=attributes(children[0]);
            if ["x","y","width","height"].iter().any(|k|flood.contains_key(*k)) {
                return Err("Unsupported SVG flood subregion".into());
            }
            let mut target=node.clone();
            target.attrs.retain(|(k,_)|k!="filter"&&k!="transform");
            let bbox=bounds::node(&target,viewport,definitions,fonts,work)?;
            let Some(b)=mask::region(&attributes(definition),"filterUnits",bbox,viewport)? else {return Ok(());};
            let fill=flood.get("flood-color").map_or("black",String::as_str);
            ops.push("q".into());
            if let Some(tf)=own.get("transform"){transforms(tf,ops)?;}
            if let Some(source)=a.get("clip-path").filter(|v|!v.is_empty()&&*v!="none") {
                clip::apply(source,definitions,viewport,ops,work)?;
            }
            opacity::paint([opacity::value(&flood, "flood-opacity")? * f64::from(parse_color(fill)?[3]) / 255., 1.], states, ops, work)?;
            ops.extend([color(fill,"rg")?,op(&[b[0],b[1],b[2]-b[0],b[3]-b[1]],"re"),"f".into(),"Q".into()]);
            opacity::finish(ops, start, page_clip, alpha, groups, work)?;
            return Ok(());
        }
        for key in ["marker-start", "marker-mid", "marker-end"] {
            if let Some(v) = a.get(key)
                && !v.is_empty()
                && v != "none"
            {
                return Err(format!("Unsupported SVG {key}"));
            }
        }
        ops.push("q".into());
        if let Some(tf) = own.get("transform") {
            transforms(tf, ops)?;
        }
        let mut viewport = viewport;
        if !is_root && local_name == "svg" {
            let x = length(a.get("x"), 0., viewport[0])?;
            let y = length(a.get("y"), 0., viewport[1])?;
            let width = length(a.get("width"), viewport[0], viewport[0])?;
            let height = length(a.get("height"), viewport[1], viewport[1])?;
            if width < 0. || height < 0. {
                return Err("Negative SVG viewport size".into());
            }
            if width == 0. || height == 0. {
                ops.push("Q".into());
                return Ok(());
            }
            ops.push(op(&[1., 0., 0., 1., x, y], "cm"));
            if a.get("overflow").is_none_or(|v| v != "visible") {
                ops.extend([op(&[0., 0., width, height], "re"), "W n".into()]);
            }
            let view_box = a
                .get("viewBox")
                .map(|value| svg_numbers(value))
                .transpose()?;
            if let Some([_, _, width, height]) = view_box.as_deref() {
                if *width < 0. || *height < 0. {
                    return Err("Invalid SVG viewBox".into());
                }
                if *width == 0. || *height == 0. {
                    ops.push("Q".into());
                    return Ok(());
                }
            }
            viewport = view_box_transform(view_box.as_deref(), &a, [width, height], ops)?;
        }
        let Some(child_clip) = opacity::clip(&ops[start..], page_clip)? else {
            ops.push("Q".into());
            return Ok(());
        };
        if let Some(source) = a
            .get("clip-path")
            .filter(|value| !value.is_empty() && *value != "none")
        {
            clip::apply(source, definitions, viewport, ops, work)?;
        }
        let stroke_start = ops.len();
        if a.get("stroke-dasharray").is_some_and(|v| v == "none") {
            ops.push("[] 0 d".into());
        }
        if let Some(da) = a.get("stroke-dasharray")
            && !da.is_empty()
            && da != "none"
        {
            let mut dash = svg_numbers(da)?;
            if dash.is_empty() || dash.iter().any(|&v| v < 0.0) {
                return Err("Invalid SVG dash array".to_string());
            }
            if dash.len() % 2 == 1 {
                dash.extend_from_within(..);
            }
            let offset = parse_svg_length_px(a.get("stroke-dashoffset").map(|s| s.as_str()), 0.0)?;
            ops.push(format!(
                "[{}] {} d",
                dash.iter().map(|&n| num(n)).collect::<Vec<_>>().join(" "),
                num(offset)
            ));
        }
        if let Some(lc) = a.get("stroke-linecap")
            && !lc.is_empty()
            && !matches!(lc.as_str(), "butt" | "round" | "square")
        {
            return Err("Invalid SVG stroke-linecap".to_string());
        }
        if let Some(lj) = a.get("stroke-linejoin")
            && !lj.is_empty()
            && !matches!(lj.as_str(), "miter" | "round" | "bevel")
        {
            return Err("Invalid SVG stroke-linejoin".to_string());
        }
        let n = |key, fallback| number(&a, viewport, key, fallback);
        for (key, values, operator) in [
            ("stroke-linecap", ["butt", "round", "square"], "J"),
            ("stroke-linejoin", ["miter", "round", "bevel"], "j"),
        ] {
            if let Some(style) = a.get(key)
                && let Some(i) = values.iter().position(|v| *v == style)
            {
                ops.push(op(&[i as f64], operator));
            }
        }
        let miter = a.get("stroke-miterlimit").map_or(Ok(4.), |v| v.parse::<f64>())
            .map_err(|_| "Invalid SVG stroke-miterlimit")?;
        if !miter.is_finite() || miter < 1. {
            return Err("Invalid SVG stroke-miterlimit".into());
        }
        ops.push(op(&[miter], "M"));
        let stroke_style = stroke_start..ops.len();
        let path = shape_path(local_name, &a, viewport, work)?;
        match local_name {
            "svg" | "g" | "a" => {}
            "rect" | "circle" | "ellipse" | "line" | "polygon" | "polyline" | "path" => {}
            "use" => {
                let id=a.get("href").and_then(|v|v.strip_prefix('#')).ok_or("Expected local SVG use reference")?;
                let target=definitions.get(id).ok_or("Missing SVG use target")?;
                ops.push(op(&[1.,0.,0.,1.,n("x",0.)?,n("y",0.)?],"cm"));
                let inherited=a.iter().filter(|(k,_)| style::inherited(k)||k.as_str()=="space").map(|(k,v)|(k.clone(),v.clone())).collect();
                let reference=*target as *const SvgEl;
                if active.contains(&reference) {return Err("Cyclic SVG use reference".into());}
                active.push(reference);
                let use_clip = opacity::clip(&ops[ops.len()-1..], child_clip)?.ok_or("Invalid SVG use transform")?;
                visit(target,&inherited,false,ops,fonts,images,masks,groups,gradients,use_clip,states,active,viewport,definitions,work,limit,depth+1)?;
                active.pop();
            }
            "image" => {
                let (x, y) = (n("x", 0.)?, n("y", 0.)?);
                let dimension = |key| {
                    a.get(key)
                        .filter(|v| v.trim() != "auto")
                        .map(|_| n(key, 0.))
                        .transpose()
                };
                let (width, height) = (dimension("width")?, dimension("height")?);
                if [width, height]
                    .into_iter()
                    .flatten()
                    .any(|value| value < 0.)
                {
                    return Err("Negative SVG image size".into());
                }
                if width != Some(0.) && height != Some(0.) {
                    let mut source =
                        image::read(a.get("href").ok_or("Missing SVG image href")?, work, depth)?;
                    if let image::Source::Svg(document) = &mut source {
                        style::apply(document, work)?;
                    }
                    let mut attrs = match &source {
                        image::Source::Svg(document) => attributes(document),
                        image::Source::Raster(_) => BTreeMap::new(),
                    };
                    let bounds = attrs
                        .get("viewBox")
                        .map(|value| svg_numbers(value))
                        .transpose()?;
                    if bounds
                        .as_ref()
                        .is_some_and(|b| b.len() != 4 || b[2] <= 0. || b[3] <= 0.)
                    {
                        return Err("Invalid SVG image viewBox".into());
                    }
                    let size = match &source {
                        image::Source::Svg(_) => image::intrinsic_size(&attrs, bounds.as_deref())?,
                        image::Source::Raster(image) => [image.width as f64, image.height as f64],
                    };
                    let (width, height) = match (width, height) {
                        (Some(width), Some(height)) => (width, height),
                        (Some(width), None) => (width, width / size[0] * size[1]),
                        (None, Some(height)) => (height / size[1] * size[0], height),
                        (None, None) => (size[0], size[1]),
                    };
                    if !width.is_finite() || !height.is_finite() {
                        return Err("SVG image dimensions exceed limit".into());
                    }
                    if size.iter().any(|n| !n.is_finite() || *n <= 0.) {
                        return Err("Invalid SVG image dimensions".into());
                    }
                    // The image establishes a separate document: isolate IDs,
                    // inherited styles and overflow, while retaining vector paths.
                    let image_start = ops.len();
                    ops.extend([
                        op(&[x, y, width, height], "re"),
                        "W n".into(),
                        op(&[1., 0., 0., 1., x, y], "cm"),
                    ]);
                    view_box_transform(
                        Some(&[0., 0., size[0], size[1]]),
                        &a,
                        [width, height],
                        ops,
                    )?;
                    ops.extend([
                        op(&[0., 0., size[0], size[1]], "re"),
                        "W n".into(),
                        "0 J".into(),
                        "0 j".into(),
                        "[] 0 d".into(),
                    ]);
                    match source {
                        image::Source::Svg(document) => {
                            // SVG2 image fitting overrides the referenced root's ratio.
                            attrs.insert("preserveAspectRatio".into(), "none".into());
                            let viewport =
                                view_box_transform(bounds.as_deref(), &attrs, size, ops)?;
                            let Some(image_clip) = opacity::clip(&ops[image_start..], child_clip)? else {
                                ops.push("Q".into()); return Ok(());
                            };
                            visit(
                                &document,
                                &BTreeMap::new(),
                                true,
                                ops,
                                fonts,
                                images,
                                masks,
                                groups,
                                gradients,
                                image_clip,
                                states,
                                active,
                                viewport,
                                &collect_definitions(&document),
                                work,
                                limit,
                                depth + 1,
                            )?;
                        }
                        image::Source::Raster(image) => {
                            ops.extend([
                                op(&[size[0], 0., 0., -size[1], 0., size[1]], "cm"),
                                format!("/Im{} Do", images.len()),
                            ]);
                            images.push(image);
                        }
                    }
                }
            }
            "text" => { text::paint_tree(
                node,
                fonts,
                a.get("space").is_some_and(|s| s == "preserve"),
                viewport,
                ops,
                states,
                work,
            )?; },
            other => return Err(format!("Unsupported SVG element {other}")),
        }
        if let Some(path) = path.filter(|path| !path.is_empty()) {
            paint_path(path,&a,local_name,stroke_style,ops,fonts,images,masks,groups,gradients,child_clip,states,active,viewport,definitions,work,limit,depth)?;
        }
        if !matches!(local_name, "text" | "image" | "use") {
            let mut styles = BTreeMap::new();
            for key in [
                "fill",
                "fill-opacity",
                "stroke",
                "stroke-opacity",
                "stroke-width",
                "fill-rule",
                "font-size",
                "space",
                "font-family",
                "font-weight",
                "font-style",
                "direction",
                "unicode-bidi",
                "text-anchor",
                "visibility",
                "stroke-dasharray",
                "stroke-dashoffset",
                "stroke-linecap",
                "stroke-linejoin",
                "stroke-miterlimit",
            ] {
                if let Some(v) = a.get(key) {
                    styles.insert(key.to_string(), v.clone());
                }
            }
            for ch in &node.children {
                if let SvgChild::El(sub) = ch {
                    visit(
                        sub,
                        &styles,
                        false,
                        ops,
                        fonts,
                        images,
                        masks,
                        groups,
                        gradients,
                        child_clip,
                        states,
                        active,
                        viewport,
                        definitions,
                        work,
                        limit,
                        depth + 1,
                    )?;
                }
            }
        }
        ops.push("Q".into());
        opacity::finish(ops, start, page_clip, alpha, groups, work)?;
        if ops.len() > limit / 2 {
            return Err("SVG output exceeds byte limit".into());
        }
        Ok(())
    }

    let (w, h) = (width * 0.75, height * 0.75);
    let mut ops = vec!["q".into(), op(&[0.75, 0., 0., -0.75, 0., h], "cm")];
    let viewport = view_box_transform(vbox.as_deref(), &root_attrs, [width, height], &mut ops)?;
    let definitions = collect_definitions(&root);
    let mut fonts = text::Fonts::default();
    let mut images = Vec::new();
    let mut masks = Vec::new();
    let mut groups = Vec::new();
    let mut gradients = Vec::new();
    let mut states = Vec::new();
    let page_clip = opacity::clip(&ops, [0., 0., w, h])?.ok_or("Invalid SVG page transform")?;
    visit(
        &root,
        &BTreeMap::new(),
        true,
        &mut ops,
        &mut fonts,
        &mut images,
        &mut masks,
        &mut groups,
        &mut gradients,
        page_clip,
        &mut states,
        &mut Vec::new(),
        viewport,
        &definitions,
        &mut work,
        limit,
        0,
    )?;
    ops.push("Q".into());
    let pdf = document(ops, fonts, images, masks, groups, gradients, states, [w,h], &mut work, limit)?;
    if format == "pdf" {
        return Ok(pdf);
    }
    rasterize(&pdf, 96., limit)
}
#[allow(clippy::too_many_arguments)]
fn document(
    ops: Vec<String>, fonts: text::Fonts, images: Vec<super::pdf_image::Image>,
    masks: Vec<mask::Mask>, groups: Vec<opacity::Group>, gradients: Vec<gradient::Gradient>, states: Vec<[f64;2]>,
    [w,h]: [f64;2], work: &mut usize, limit: usize,
) -> Result<Vec<u8>,String> {
    let stream: Vec<u8> = ops.join("\n").chars().map(|c| c as u8).collect();
    if stream.len() > limit {
        return Err("SVG output exceeds byte limit".into());
    }
    let compressed = crate::commands::codecs::zlib_compress(&stream);
    let mut contents = format!(
        "<<\n/Filter /FlateDecode\n/Length {}\n>>\nstream\n",
        compressed.len()
    )
    .into_bytes();
    contents.extend_from_slice(&compressed);
    contents.extend_from_slice(b"\nendstream");
    let (font_resources, font_objects) = fonts.objects(7, work)?;
    let mut image_objects = Vec::new();
    let mut image_resources = String::new();
    for (index, image) in images.into_iter().enumerate() {
        let number = 7 + font_objects.len() + image_objects.len();
        image_resources.push_str(&format!("/Im{index} {number} 0 R\n"));
        let (body, alpha) = image.objects(number, true);
        image_objects.push(body);
        if let Some(alpha) = alpha {
            image_objects.push(alpha);
        }
    }
    let (mask_resources, mask_states, mask_objects) = mask::objects(masks, 7+font_objects.len()+image_objects.len(), work)?;
    let (group_resources, group_states, group_objects) = opacity::objects(groups, 7+font_objects.len()+image_objects.len()+mask_objects.len(), work)?;
    let (gradient_resources, gradient_objects) = gradient::objects(gradients, 7+font_objects.len()+image_objects.len()+mask_objects.len()+group_objects.len(), work)?;
    let paint_states: String = states.into_iter().enumerate().map(|(index, [fill, stroke])|
        format!("/A{index} << /Type /ExtGState /ca {} /CA {} >>\n", num(fill), num(stroke))).collect();
    let mut bodies=vec![b"<<\n/Type /Catalog\n/Pages 2 0 R\n>>".to_vec(),
        b"<<\n/Type /Pages\n/Count 1\n/Kids [ 5 0 R ]\n>>".to_vec(),b"<<\n/Producer (@poe-code/pdf-ast)\n>>".to_vec(),contents,
        format!("<<\n/Type /Page\n/Parent 2 0 R\n/MediaBox [ 0 0 {} {} ]\n/Resources 6 0 R\n/Contents 4 0 R\n>>",num(w),num(h)).into_bytes(),
        format!("<< /Font << {font_resources} >> /XObject << {image_resources} {mask_resources} {group_resources} {gradient_resources} >> /ExtGState << {mask_states} {paint_states} {group_states} >> >>").into_bytes()];
    bodies.extend(font_objects);
    bodies.extend(image_objects);
    bodies.extend(mask_objects);
    bodies.extend(group_objects);
    bodies.extend(gradient_objects);
    write_objects("1.7", &bodies, limit).ok_or_else(|| "SVG output exceeds byte limit".into())

}
fn rasterize(pdf: &[u8], dpi: f64, limit: usize) -> Result<Vec<u8>,String> {
    let mut source = PageSource::open(pdf, "", false, None, &Default::default(), None).map_err(|_| "Invalid SVG page")?;
    source
        .raster(
            1,
            &RasterOptions {
                backend: RasterBackend::Svg,
                tiff: None,
                jpeg: None,
                format: "RGBA",
                color: "rgb",
                transparent: true,
                antialias: true,
                text_aa: true,
                thin_line_mode: "none",
                overprint: false,
                hide_text: false,
                dpi: [dpi; 2],
                paper: None,
                scale: [0; 3],
                scale_before_rotation: false,
                crop: [0.; 4],
                cropbox: false,
                hide_annotations: false,
                limit,
            },
        )
        .ok_or_else(|| "SVG pixel limit exceeded".into())
}
fn collect_definitions(root: &SvgEl) -> BTreeMap<String, &SvgEl> {
    let mut definitions = BTreeMap::new();
    let mut pending = vec![root];
    while let Some(node) = pending.pop() {
        if let Some(id) = node.get_attr("id") {
            definitions.entry(xml_unescape_str(id)).or_insert(node);
        }
        pending.extend(node.children.iter().rev().filter_map(|child| {
            if let SvgChild::El(node) = child {
                Some(node)
            } else {
                None
            }
        }));
    }
    definitions
}
fn attributes(node: &SvgEl) -> BTreeMap<String, String> {
    let mut result: BTreeMap<_, _> = node
        .attrs
        .iter()
        .map(|(key, value)| {
            (
                key.rsplit(':').next().unwrap_or(key).to_owned(),
                xml_unescape_str(value),
            )
        })
        .collect();
    // SVG2 href takes precedence over xlink:href regardless of attribute order.
    if let Some(href) = node.get_attr("href") {
        result.insert("href".into(), xml_unescape_str(href));
    }
    if let Some(style) = result.get("style").cloned() {
        for declaration in style.split(';') {
            if let Some((key, value)) = declaration.split_once(':') {
                result.insert(key.trim().to_owned(), value.trim().to_owned());
            }
        }
    }
    result
}
fn number(
    attributes: &BTreeMap<String, String>,
    viewport: [f64; 2],
    key: &str,
    fallback: f64,
) -> Result<f64, String> {
    let relative = match key {
        "x" | "x1" | "x2" | "cx" | "rx" | "width" => viewport[0],
        "y" | "y1" | "y2" | "cy" | "ry" | "height" => viewport[1],
        "r" | "stroke-width" => viewport[0].hypot(viewport[1]) / 2_f64.sqrt(),
        _ => return parse_svg_length_px(attributes.get(key).map(String::as_str), fallback),
    };
    length(attributes.get(key), fallback, relative)
}
fn shape_path(
    name: &str,
    a: &BTreeMap<String, String>,
    viewport: [f64; 2],
    work: &mut usize,
) -> Result<Option<Vec<String>>, String> {
    let n = |key, fallback| number(a, viewport, key, fallback);
    let mut path = Vec::new();
    match name {
        "rect" => {
            let (x, y, w, h) = (n("x", 0.)?, n("y", 0.)?, n("width", 0.)?, n("height", 0.)?);
            let rx = n("rx", n("ry", 0.)?)?;
            let ry = n("ry", rx)?;
            if [w, h, rx, ry].into_iter().any(|v| v < 0.) {
                return Err("Negative SVG rectangle size".into());
            }
            if w > 0. && h > 0. {
                let (rx, ry) = (rx.min(w / 2.), ry.min(h / 2.));
                if rx == 0. || ry == 0. {
                    path.push(op(&[x, y, w, h], "re"));
                } else {
                    let (r, b) = (x + w, y + h);
                    let (kx, ky) = (rx * K, ry * K);
                    path.extend([
                        op(&[x + rx, y], "m"),
                        op(&[r - rx, y], "l"),
                        op(&[r - rx + kx, y, r, y + ry - ky, r, y + ry], "c"),
                        op(&[r, b - ry], "l"),
                        op(&[r, b - ry + ky, r - rx + kx, b, r - rx, b], "c"),
                        op(&[x + rx, b], "l"),
                        op(&[x + rx - kx, b, x, b - ry + ky, x, b - ry], "c"),
                        op(&[x, y + ry], "l"),
                        op(&[x, y + ry - ky, x + rx - kx, y, x + rx, y], "c"),
                        "h".into(),
                    ]);
                }
            }
        }
        "circle" | "ellipse" => {
            let (x, y) = (n("cx", 0.)?, n("cy", 0.)?);
            let (rx, ry) = if name == "circle" {
                let r = n("r", 0.)?;
                (r, r)
            } else {
                (n("rx", 0.)?, n("ry", 0.)?)
            };
            if rx < 0. || ry < 0. {
                return Err("Negative SVG radius".into());
            }
            if rx > 0. && ry > 0. {
                let (kx, ky) = (rx * K, ry * K);
                path.extend([
                    op(&[x + rx, y], "m"),
                    op(&[x + rx, y + ky, x + kx, y + ry, x, y + ry], "c"),
                    op(&[x - kx, y + ry, x - rx, y + ky, x - rx, y], "c"),
                    op(&[x - rx, y - ky, x - kx, y - ry, x, y - ry], "c"),
                    op(&[x + kx, y - ry, x + rx, y - ky, x + rx, y], "c"),
                    "h".into(),
                ]);
            }
        }
        "line" => path.extend([
            op(&[n("x1", 0.)?, n("y1", 0.)?], "m"),
            op(&[n("x2", 0.)?, n("y2", 0.)?], "l"),
        ]),
        "polygon" | "polyline" => {
            let p = svg_numbers(a.get("points").map(String::as_str).unwrap_or(""))?;
            if p.len() % 2 != 0 {
                return Err("Invalid SVG points".into());
            }
            for (i, xy) in p.as_chunks::<2>().0.iter().enumerate() {
                path.push(op(xy, if i == 0 { "m" } else { "l" }));
            }
            if name == "polygon" {
                path.push("h".into());
            }
        }
        "path" => path = path::parse(a.get("d").map(String::as_str).unwrap_or(""), work)?,
        _ => return Ok(None),
    }
    Ok(Some(path))
}
fn length(value: Option<&String>, fallback: f64, relative: f64) -> Result<f64, String> {
    if let Some(percent) = value.and_then(|v| v.trim().strip_suffix('%')) {
        let number = percent
            .trim()
            .parse::<f64>()
            .map_err(|_| "Invalid SVG percentage")?
            * relative
            / 100.;
        if number.is_finite() {
            Ok(number)
        } else {
            Err("Invalid SVG percentage".into())
        }
    } else {
        let number = parse_svg_length_px(value.map(String::as_str), fallback)?;
        if number.is_finite() {
            Ok(number)
        } else {
            Err("SVG length exceeds limit".into())
        }
    }
}
fn view_box_transform(
    view_box: Option<&[f64]>,
    attributes: &BTreeMap<String, String>,
    viewport: [f64; 2],
    ops: &mut Vec<String>,
) -> Result<[f64; 2], String> {
    let Some(bounds) = view_box else {
        return Ok(viewport);
    };
    let [x, y, width, height] = bounds else {
        return Err("Invalid SVG viewBox".into());
    };
    if *width <= 0. || *height <= 0. {
        return Err("Invalid SVG viewBox".into());
    }
    let mut preserve = attributes
        .get("preserveAspectRatio")
        .map_or("xMidYMid meet", String::as_str)
        .split_whitespace();
    let mut alignment = preserve.next().ok_or("Invalid SVG preserveAspectRatio")?;
    if alignment == "defer" {
        alignment = preserve.next().ok_or("Invalid SVG preserveAspectRatio")?;
    }
    let mode = preserve.next().unwrap_or("meet");
    if !matches!(mode, "meet" | "slice") || preserve.next().is_some() {
        return Err("Invalid SVG preserveAspectRatio".into());
    }
    let (mut sx, mut sy) = (viewport[0] / width, viewport[1] / height);
    let (ax, ay) = match alignment {
        "none" => (0., 0.),
        "xMinYMin" => (0., 0.),
        "xMidYMin" => (0.5, 0.),
        "xMaxYMin" => (1., 0.),
        "xMinYMid" => (0., 0.5),
        "xMidYMid" => (0.5, 0.5),
        "xMaxYMid" => (1., 0.5),
        "xMinYMax" => (0., 1.),
        "xMidYMax" => (0.5, 1.),
        "xMaxYMax" => (1., 1.),
        _ => return Err("Invalid SVG preserveAspectRatio".into()),
    };
    if alignment != "none" {
        sx = if mode == "slice" {
            sx.max(sy)
        } else {
            sx.min(sy)
        };
        sy = sx;
    }
    let matrix = [
        sx,
        0.,
        0.,
        sy,
        (viewport[0] - width * sx) * ax - x * sx,
        (viewport[1] - height * sy) * ay - y * sy,
    ];
    if matrix.iter().any(|value| !value.is_finite()) {
        return Err("SVG viewport transform exceeds limit".into());
    }
    ops.push(op(&matrix, "cm"));
    Ok([*width, *height])
}
fn transforms(mut source: &str, ops: &mut Vec<String>) -> Result<(), String> {
    loop {
        source = source.trim_start_matches(|c: char| c.is_whitespace() || c == ',');
        if source.is_empty() {
            return Ok(());
        }
        let (name, rest) = source.split_once('(').ok_or("Invalid SVG transform")?;
        let (values, tail) = rest.split_once(')').ok_or("Invalid SVG transform")?;
        source = tail;
        let args = svg_numbers(values)?;
        let name = name.trim();
        match (name, args.as_slice()) {
            ("matrix", [_, _, _, _, _, _]) => ops.push(op(&args, "cm")),
            ("translate", [x, ..]) if args.len() <= 2 => {
                ops.push(op(&[1., 0., 0., 1., *x, *args.get(1).unwrap_or(&0.)], "cm"))
            }
            ("scale", [x, ..]) if args.len() <= 2 => {
                ops.push(op(&[*x, 0., 0., *args.get(1).unwrap_or(x), 0., 0.], "cm"))
            }
            ("rotate", [angle, ..]) if matches!(args.len(), 1 | 3) => {
                let (x, y) = (
                    args.get(1).copied().unwrap_or(0.),
                    args.get(2).copied().unwrap_or(0.),
                );
                let (s, c) = angle.to_radians().sin_cos();
                ops.extend([
                    op(&[1., 0., 0., 1., x, y], "cm"),
                    op(&[c, s, -s, c, 0., 0.], "cm"),
                    op(&[1., 0., 0., 1., -x, -y], "cm"),
                ]);
            }
            ("skewX", [angle]) => ops.push(op(&[1.,0.,angle.to_radians().tan(),1.,0.,0.],"cm")),
            ("skewY", [angle]) => ops.push(op(&[1.,angle.to_radians().tan(),0.,1.,0.,0.],"cm")),
            _ => return Err(format!("Unsupported SVG transform {name}")),
        }
    }
}
