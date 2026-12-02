mod git_ops;
mod host_server;
mod mcp_installer;
mod notify;
mod runner;
mod updater;

use host_server::HostServerState;
use runner::RunnerState;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .manage(RunnerState::default())
        .manage(HostServerState::default())
        .invoke_handler(tauri::generate_handler![
            runner::launch_local_agent,
            runner::stop_local_agent,
            git_ops::check_git_repo,
            git_ops::prepare_task_worktree,
            mcp_installer::install_mcp_config,
            notify::send_os_notification,
            host_server::get_host_network_info,
            host_server::get_host_config,
            host_server::set_host_config,
            host_server::get_local_server_status,
            host_server::start_local_server,
            host_server::stop_local_server,
            updater::get_app_version,
            updater::check_github_update,
            updater::download_and_apply_update,
            updater::restart_updated_app,
            updater::open_external_url,
        ])
        .build(tauri::generate_context!())
        .expect("error while building AgentHub Desktop");

    app.run(|app_handle, event| {
        if let tauri::RunEvent::Exit = event {
            host_server::shutdown_sync(app_handle);
        }
    });
}
