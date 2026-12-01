mod git_ops;
mod mcp_installer;
mod notify;
mod runner;

use runner::RunnerState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(RunnerState::default())
        .invoke_handler(tauri::generate_handler![
            runner::launch_local_agent,
            runner::stop_local_agent,
            git_ops::check_git_repo,
            git_ops::prepare_task_worktree,
            mcp_installer::install_mcp_config,
            notify::send_os_notification,
        ])
        .run(tauri::generate_context!())
        .expect("error while running AgentHub Desktop");
}
