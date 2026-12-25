use super::{collect_operand, ssh_matches_patterns, ssh_options};
use crate::ExecutionBudget;
use crate::vfs::fuse::FuseFileSystem;
use std::collections::BTreeMap;

// Configuration is data: even Match must never run a host or shell command.
pub(super) fn read(
    path: &str,
    host: &str,
    local_user: &str,
    config: &mut BTreeMap<String, Vec<String>>,
    fs: &dyn FuseFileSystem,
    budget: &ExecutionBudget,
) -> Result<(), String> {
    let bytes = collect_operand(fs, budget, path)?;
    let text = String::from_utf8_lossy(&bytes);
    let mut active = true;
    for (number, line) in text.lines().enumerate() {
        budget.check_cancelled()?;
        let result = (|| {
            let line = line.trim();
            if line.is_empty() || line.starts_with('#') {
                return Ok(());
            }
            let (key, values) = ssh_options::parse(line)?;
            match key.as_str() {
                "host" => {
                    active = ssh_matches_patterns(
                        host.to_ascii_lowercase().as_bytes(),
                        values.join(",").to_ascii_lowercase().as_bytes(),
                    );
                }
                "match" => {
                    active = true;
                    let mut criteria = values.iter();
                    while let Some(criterion) = criteria.next() {
                        let criterion = criterion.to_ascii_lowercase();
                        if criterion == "all" {
                            if values.len() != 1 {
                                return Err("Match all must appear alone".to_string());
                            }
                            continue;
                        }
                        let subject = match criterion.as_str() {
                            "host" => config.get("hostname").map_or(host, |v| v[0].as_str()),
                            "originalhost" => host,
                            "user" => config.get("user").map_or(local_user, |v| v[0].as_str()),
                            "localuser" => local_user,
                            _ => {
                                return Err(format!(
                                    "unsupported Match criterion in sandbox: {criterion}"
                                ));
                            }
                        };
                        let pattern = criteria
                            .next()
                            .ok_or_else(|| format!("missing Match {criterion} pattern"))?;
                        active &= ssh_matches_patterns(subject.as_bytes(), pattern.as_bytes());
                    }
                }
                "port" => {
                    if values.len() != 1 {
                        return Err("keyword port extra arguments at end of line".to_string());
                    }
                    let value = values[0]
                        .parse::<u16>()
                        .ok()
                        .filter(|&value| value > 0)
                        .ok_or_else(|| format!("Bad port '{}'.", values[0]))?;
                    if active {
                        config.entry(key).or_insert_with(|| vec![value.to_string()]);
                    }
                }
                _ => {
                    // Invalid settings are errors even in an unselected block.
                    if active {
                        ssh_options::set(config, &key, values)?;
                    } else {
                        ssh_options::set(&mut BTreeMap::new(), &key, values)?;
                    }
                }
            }
            Ok(())
        })();
        result.map_err(|error| format!("{path} line {}: {error}", number + 1))?;
    }
    Ok(())
}
