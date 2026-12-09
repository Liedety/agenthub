use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

fn backup_if_exists(path: &Path) -> Result<(), String> {
    if path.exists() {
        let ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0);
        let bak = PathBuf::from(format!("{}.bak.{ts}", path.display()));
        std::fs::copy(path, &bak).map_err(|e| format!("Backup failed: {e}"))?;
    }
    Ok(())
}

fn upsert_json_server(path: &Path, root_key: &str, entry: Value) -> Result<String, String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("mkdir failed: {e}"))?;
    }
    backup_if_exists(path)?;

    let mut doc: Value = if path.exists() {
        let raw = std::fs::read_to_string(path).map_err(|e| format!("Read failed: {e}"))?;
        serde_json::from_str(&raw).unwrap_or_else(|_| json!({}))
    } else {
        json!({})
    };

    if !doc.is_object() {
        doc = json!({});
    }
    let root = doc.as_object_mut().unwrap();
    let servers = root
        .entry(root_key)
        .or_insert_with(|| json!({}))
        .as_object_mut()
        .ok_or_else(|| format!("Expected '{root_key}' object in {}", path.display()))?;
    servers.insert("agenthub".to_string(), entry);

    let pretty = serde_json::to_string_pretty(&doc).map_err(|e| e.to_string())?;
    std::fs::write(path, pretty).map_err(|e| format!("Write failed: {e}"))?;
    Ok(path.display().to_string())
}

fn upsert_codex_toml(existing: &str, mcp_url: &str) -> String {
    let block = format!(
        "[mcp_servers.agenthub]\nurl = \"{mcp_url}\"\nbearer_token_env_var = \"AGENTHUB_TOKEN\""
    );
    let lines: Vec<&str> = existing.lines().collect();
    let mut out: Vec<String> = Vec::new();
    let mut i = 0;
    let mut replaced = false;
    while i < lines.len() {
        if lines[i].trim() == "[mcp_servers.agenthub]" {
            if !replaced {
                out.push(block.clone());
                replaced = true;
            }
            i += 1;
            while i < lines.len() {
                let next_trimmed = lines[i].trim();
                if next_trimmed.starts_with('[') && next_trimmed.ends_with(']') {
                    break;
                }
                i += 1;
            }
            continue;
        }
        out.push(lines[i].to_string());
        i += 1;
    }
    if !replaced {
        if !out.is_empty() && !out.last().is_some_and(|l| l.is_empty()) {
            out.push(String::new());
        }
        out.push(block);
    }
    let mut joined = out.join("\n");
    if !joined.ends_with('\n') {
        joined.push('\n');
    }
    joined
}

#[tauri::command]
pub fn install_mcp_config(
    client_kind: String,
    mcp_url: String,
    token: String,
) -> Result<String, String> {
    let clean_token = token.trim();
    if clean_token.is_empty() || clean_token.contains("<YOUR_AGENTHUB_PAT_TOKEN>") {
        return Err("PAT token is required. Generate or rotate a token first.".to_string());
    }
    let home = dirs::home_dir().ok_or("Cannot determine user home directory")?;
    let auth_header = format!("Bearer {clean_token}");

    match client_kind.as_str() {
        "antigravity" => {
            let p = home.join(".gemini").join("config").join("mcp_config.json");
            upsert_json_server(
                &p,
                "mcpServers",
                json!({
                    "url": mcp_url,
                    "headers": { "Authorization": auth_header }
                }),
            )
        }
        "opencode" => {
            let p = home.join(".config").join("opencode").join("opencode.json");
            upsert_json_server(
                &p,
                "mcp",
                json!({
                    "type": "remote",
                    "url": mcp_url,
                    "headers": { "Authorization": auth_header }
                }),
            )
        }
        "claude_code" => {
            let p = home.join(".claude.json");
            upsert_json_server(
                &p,
                "mcpServers",
                json!({
                    "type": "http",
                    "url": mcp_url,
                    "headers": { "Authorization": auth_header }
                }),
            )
        }
        "cursor" => {
            let p = home.join(".cursor").join("mcp.json");
            upsert_json_server(
                &p,
                "mcpServers",
                json!({
                    "url": mcp_url,
                    "headers": { "Authorization": auth_header }
                }),
            )
        }
        "gemini_cli" => {
            let p = home.join(".gemini").join("settings.json");
            upsert_json_server(
                &p,
                "mcpServers",
                json!({
                    "httpUrl": mcp_url,
                    "headers": { "Authorization": auth_header }
                }),
            )
        }
        "codex" => {
            let p = home.join(".codex").join("config.toml");
            if let Some(parent) = p.parent() {
                std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
            }
            backup_if_exists(&p)?;
            let existing = if p.exists() {
                std::fs::read_to_string(&p).map_err(|e| e.to_string())?
            } else {
                String::new()
            };
            let updated = upsert_codex_toml(&existing, &mcp_url);
            std::fs::write(&p, updated).map_err(|e| e.to_string())?;
            Ok(p.display().to_string())
        }
        other => Err(format!("Unsupported client '{other}'")),
    }
}
