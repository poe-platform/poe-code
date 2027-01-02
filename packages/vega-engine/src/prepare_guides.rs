use crate::{
    Budget,
    value::{Value, text, truthy},
};

// One admission walk serves named guide declarations and selection planning.
// The callback receives a globally visible name, if any, and an admitted
// encoding/property. Symbol legend children have their own synthetic scope.
pub(super) fn visit(
    spec: &Value,
    config: &Value,
    scale_kind: &impl Fn(&str, &mut Budget) -> Result<String, String>,
    budget: &mut Budget,
    visit: &mut impl FnMut(Option<&Value>, &Value, &mut Budget) -> Result<(), String>,
) -> Result<(), String> {
    if let Some(title) = spec.get("title") {
        let encode = title.get("encode");
        let group = encode.and_then(|e| e.get("group"));
        visit(
            group.and_then(|e| e.get("name")),
            group.unwrap_or(&Value::Null),
            budget,
        )?;
        let title_encode = encode.and_then(|e| e.get("title")).filter(|e| truthy(e));
        let name = title_encode.and_then(|e| e.get("name")).or_else(|| {
            if title_encode.is_none() {
                encode
                    .and_then(|e| e.get("name"))
                    .or_else(|| title.get("name"))
            } else {
                None
            }
        });
        visit(
            name,
            title_encode.or(encode).unwrap_or(&Value::Null),
            budget,
        )?;
        let lookup = |key: &str| {
            title
                .get(key)
                .or_else(|| config.get("title").and_then(|c| c.get(key)))
        };
        properties(
            &lookup,
            "text orient anchor align angle limit frame offset subtitlePadding dx dy color font fontSize fontStyle fontWeight lineHeight baseline",
            budget,
            visit,
        )?;
        if title.get("subtitle").is_some_and(truthy) {
            let subtitle = encode.and_then(|e| e.get("subtitle"));
            visit(
                subtitle.and_then(|e| e.get("name")),
                subtitle.unwrap_or(&Value::Null),
                budget,
            )?;
            properties(
                &lookup,
                "subtitle subtitleColor subtitleFont subtitleFontSize subtitleFontStyle subtitleFontWeight subtitleLineHeight",
                budget,
                visit,
            )?;
        }
    }
    if let Some(Value::Array(legends)) = spec.get("legends") {
        for legend in legends {
            budget.charge(1)?;
            let cfg = config.get("legend");
            let lookup = |key: &str| legend.get(key).or_else(|| cfg.and_then(|c| c.get(key)));
            let mut scales = [
                "size",
                "shape",
                "fill",
                "stroke",
                "strokeWidth",
                "strokeDash",
                "opacity",
            ]
            .into_iter()
            .filter_map(|channel| {
                legend
                    .get(channel)
                    .filter(|v| truthy(v))
                    .map(|v| (channel, text(v)))
            });
            let canonical = scales.next();
            let gradient = match legend.get("type").map(text).as_deref() {
                Some("gradient") => true,
                None | Some("") => {
                    if let Some((channel, name)) = canonical {
                        matches!(channel, "fill" | "stroke")
                            && scales.next().is_none()
                            && !matches!(
                                scale_kind(&name, budget)?.as_str(),
                                "ordinal" | "band" | "point"
                            )
                    } else {
                        false
                    }
                }
                _ => false,
            };
            for part in [
                "legend", "title", "gradient", "entries", "symbols", "labels",
            ] {
                let enabled = match part {
                    "title" => legend
                        .get("title")
                        .is_some_and(|v| !matches!(v, Value::Null)),
                    "gradient" => gradient,
                    "entries" | "symbols" => !gradient,
                    _ => true,
                };
                if !enabled {
                    continue;
                }
                let encode = legend.get("encode").and_then(|e| e.get(part));
                let global = gradient || matches!(part, "legend" | "title");
                visit(
                    encode.and_then(|e| if global { e.get("name") } else { None }),
                    encode.unwrap_or(&Value::Null),
                    budget,
                )?;
                let keys = match part {
                    "legend" => {
                        "orient offset padding titlePadding cornerRadius fillColor strokeColor legendX legendY format formatType tickCount symbolLimit values tickMinStep"
                    }
                    "title" => {
                        "title titleOrient titleAnchor titleColor titleOpacity titleFont titleFontSize titleFontStyle titleFontWeight titleLimit titleLineHeight titleAlign titleBaseline"
                    }
                    "gradient" => {
                        "gradientLength gradientThickness gradientStrokeColor gradientStrokeWidth gradientOpacity"
                    }
                    "entries" => "clipHeight columns gridAlign rowPadding columnPadding",
                    "symbols" => {
                        "symbolOffset symbolFillColor symbolType symbolSize symbolStrokeColor symbolDash symbolDashOffset symbolStrokeWidth symbolOpacity"
                    }
                    "labels" if gradient => {
                        "labelColor labelOpacity labelFont labelFontSize labelFontStyle labelFontWeight labelLimit labelOffset labelOverlap labelSeparation"
                    }
                    "labels" => {
                        "labelAlign labelBaseline labelColor labelOpacity labelFont labelFontSize labelFontStyle labelFontWeight labelLimit labelOffset"
                    }
                    _ => "",
                };
                properties(&lookup, keys, budget, visit)?;
            }
            // These properties style the frame only through config; authored
            // strokeWidth/strokeDash instead name symbol scales.
            for key in ["strokeWidth", "strokeDash"] {
                if let Some(value) = cfg.and_then(|c| c.get(key)) {
                    visit(None, value, budget)?;
                }
            }
        }
    }
    if let Some(Value::Array(axes)) = spec.get("axes") {
        for axis in axes {
            budget.charge(1)?;
            let orient = axis
                .get("orient")
                .map(text)
                .unwrap_or_else(|| "bottom".into());
            let layers = [
                "axis",
                if matches!(orient.as_str(), "left" | "right") {
                    "axisY"
                } else {
                    "axisX"
                },
                match orient.as_str() {
                    "left" => "axisLeft",
                    "right" => "axisRight",
                    "top" => "axisTop",
                    _ => "axisBottom",
                },
                if let Some(name) = axis.get("scale") {
                    if scale_kind(&text(name), budget)? == "band" {
                        "axisBand"
                    } else {
                        ""
                    }
                } else {
                    ""
                },
            ];
            let lookup = |key: &str| {
                axis.get(key).or_else(|| {
                    layers
                        .iter()
                        .rev()
                        .find_map(|layer| config.get(layer).and_then(|c| c.get(key)))
                })
            };
            for part in ["axis", "grid", "ticks", "labels", "domain", "title"] {
                let enabled = match part {
                    "axis" => true,
                    "title" => axis.get("title").is_some_and(|v| !matches!(v, Value::Null)),
                    _ => lookup(part).map(truthy).unwrap_or(part != "grid"),
                };
                if !enabled {
                    continue;
                }
                let encode = axis.get("encode").and_then(|e| e.get(part));
                visit(
                    encode.and_then(|e| e.get("name")),
                    encode.unwrap_or(&Value::Null),
                    budget,
                )?;
                let keys = match part {
                    "axis" => {
                        "orient offset position titlePadding minExtent maxExtent translate format formatType tickCount values tickMinStep tickBand tickExtra"
                    }
                    "grid" => {
                        "gridColor gridCap gridDash gridDashOffset gridOpacity gridWidth tickRound tickOffset bandPosition"
                    }
                    "ticks" => {
                        "tickColor tickCap tickDash tickDashOffset tickOpacity tickWidth tickSize tickRound tickOffset bandPosition"
                    }
                    "labels" => {
                        "labelAngle labelColor labelOpacity labelFont labelFontSize labelFontWeight labelFontStyle labelLimit labelLineHeight labelAlign labelBaseline labelPadding labelOffset labelFlush labelFlushOffset labelBound labelOverlap labelSeparation tickOffset"
                    }
                    "domain" => {
                        "domainColor domainCap domainDash domainDashOffset domainWidth domainOpacity"
                    }
                    "title" => {
                        "title titleAnchor titleColor titleOpacity titleFont titleFontSize titleFontStyle titleFontWeight titleLimit titleLineHeight titleAlign titleAngle titleBaseline titleX titleY"
                    }
                    _ => "",
                };
                properties(&lookup, keys, budget, visit)?;
            }
        }
    }
    Ok(())
}

fn properties<'a>(
    lookup: &impl Fn(&str) -> Option<&'a Value>,
    keys: &str,
    budget: &mut Budget,
    visit: &mut impl FnMut(Option<&Value>, &Value, &mut Budget) -> Result<(), String>,
) -> Result<(), String> {
    for key in keys.split_whitespace() {
        budget.charge(1)?;
        if let Some(value) = lookup(key) {
            visit(None, value, budget)?;
        }
    }
    Ok(())
}

pub(super) fn scale_kind(
    scopes: &[&Value],
    retained: &std::collections::BTreeMap<String, crate::scale::Scale>,
    name: &str,
    budget: &mut Budget,
) -> Result<String, String> {
    for spec in scopes.iter().rev() {
        budget.charge(1)?;
        if let Some(Value::Array(scales)) = spec.get("scales") {
            for scale in scales {
                budget.charge(1)?;
                if let Some(value) = scale.get("name") {
                    crate::value::work(value, budget, 0)?;
                    if text(value) == name {
                        if let Some(kind) = scale.get("type") {
                            crate::value::work(kind, budget, 0)?;
                            return Ok(text(kind));
                        }
                        return Ok("linear".into());
                    }
                }
            }
        }
    }
    budget.charge(name.len() + 1)?;
    Ok(retained
        .get(name)
        .map(|s| s.kind.clone())
        .unwrap_or_else(|| "linear".into()))
}
