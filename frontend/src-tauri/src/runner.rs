use std::collections::HashMap;
use std::process::Stdio;
use std::sync::Arc;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[derive(Default)]
pub struct RunnerState {
    children: Arc<Mutex<HashMap<String, Arc<Mutex<Child>>>>>,
}

fn default_binary(runner_kind: &str) -> Result<&'static str, String> {
    match runner_kind {
        "opencode" => Ok("opencode"),
        "claude_code" => Ok("claude"),
        "codex" => Ok("codex"),
        "gemini_cli" => Ok("gemini"),
        other => Err(format!(
            "Runner '{other}' does not have an automatic CLI preset; configure a custom binary path or use manual mode."
        )),
    }
}

fn build_args(runner_kind: &str, prompt: &str) -> Vec<String> {
    match runner_kind {
        "opencode" => vec!["run".to_string(), prompt.to_string()],
        "claude_code" => vec!["-p".to_string(), prompt.to_string()],
        "codex" => vec!["exec".to_string(), prompt.to_string()],
        "gemini_cli" => vec!["-p".to_string(), prompt.to_string()],
        _ => vec![prompt.to_string()],
    }
}

fn resolve_command(bin: &str) -> Command {
    #[cfg(windows)]
    {
        if !bin.ends_with(".exe") && !bin.ends_with(".cmd") {
            let candidate_cmd = format!("{bin}.cmd");
            if std::process::Command::new("where")
                .arg(&candidate_cmd)
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
            {
                return Command::new(candidate_cmd);
            }
        }
    }
    Command::new(bin)
}

#[tauri::command]
pub async fn launch_local_agent(
    app: AppHandle,
    state: State<'_, RunnerState>,
    run_id: String,
    runner_kind: String,
    binary_override: Option<String>,
    work_dir: String,
    prompt: String,
    hub_url: String,
) -> Result<String, String> {
    let bin = match binary_override
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(custom) => custom.to_string(),
        None => default_binary(&runner_kind)?.to_string(),
    };

    let args = build_args(&runner_kind, &prompt);
    let mut cmd = resolve_command(&bin);
    cmd.args(&args)
        .current_dir(&work_dir)
        .env("AGENTHUB_URL", &hub_url)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn '{bin}' in '{work_dir}': {e}"))?;

    let stdout = child.stdout.take();
    let stderr = child.stderr.take();

    let child_arc = Arc::new(Mutex::new(child));
    state
        .children
        .lock()
        .await
        .insert(run_id.clone(), child_arc.clone());

    let app_out = app.clone();
    let id_out = run_id.clone();
    if let Some(out) = stdout {
        tokio::spawn(async move {
            let mut lines = BufReader::new(out).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_out.emit(
                    "runner-log",
                    serde_json::json!({"run_id": id_out, "stream": "stdout", "line": line}),
                );
            }
        });
    }

    let app_err = app.clone();
    let id_err = run_id.clone();
    if let Some(err) = stderr {
        tokio::spawn(async move {
            let mut lines = BufReader::new(err).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                let _ = app_err.emit(
                    "runner-log",
                    serde_json::json!({"run_id": id_err, "stream": "stderr", "line": line}),
                );
            }
        });
    }

    let children_map = state.children.clone();
    let id_wait = run_id.clone();
    tokio::spawn(async move {
        let status = loop {
            let mut guard = child_arc.lock().await;
            match guard.try_wait() {
                Ok(Some(st)) => break Some(st.code().unwrap_or(-1)),
                Ok(None) => {
                    drop(guard);
                    tokio::time::sleep(std::time::Duration::from_millis(250)).await;
                }
                Err(_) => break None,
            }
        };
        children_map.lock().await.remove(&id_wait);
        let _ = app.emit(
            "runner-exit",
            serde_json::json!({"run_id": id_wait, "exit_code": status}),
        );
    });

    Ok(run_id)
}

#[tauri::command]
pub async fn stop_local_agent(
    state: State<'_, RunnerState>,
    run_id: String,
) -> Result<bool, String> {
    let child_opt = state.children.lock().await.remove(&run_id);
    if let Some(child_arc) = child_opt {
        let mut child = child_arc.lock().await;
        child
            .kill()
            .await
            .map_err(|e| format!("Failed to kill process: {e}"))?;
        return Ok(true);
    }
    Ok(false)
}
