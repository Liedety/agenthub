mod git_ops;
mod host_server;
mod mcp_installer;
mod notify;
mod runner;
mod updater;

use host_server::HostServerState;
use runner::RunnerState;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::Manager;

struct TrayState {
    available: AtomicBool,
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .manage(RunnerState::default())
        .manage(HostServerState::default())
        .manage(TrayState {
            available: AtomicBool::new(false),
        })
        .setup(|app| {
            if let (Ok(show_item), Ok(quit_item)) = (
                MenuItem::with_id(app, "show", "Show AgentHub", true, None::<&str>),
                MenuItem::with_id(app, "quit", "Quit AgentHub", true, None::<&str>),
            ) {
                if let Ok(menu) = Menu::with_items(app, &[&show_item, &quit_item]) {
                    let mut builder = TrayIconBuilder::with_id("agenthub-tray")
                        .menu(&menu)
                        .tooltip("AgentHub")
                        .show_menu_on_left_click(false)
                        .on_menu_event(|app, event| match event.id.as_ref() {
                            "show" => {
                                if let Some(win) = app.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                            }
                            "quit" => {
                                host_server::shutdown_sync(app);
                                app.exit(0);
                            }
                            _ => {}
                        })
                        .on_tray_icon_event(|tray, event| {
                            if let TrayIconEvent::Click {
                                button: MouseButton::Left,
                                button_state: MouseButtonState::Up,
                                ..
                            } = event
                            {
                                let app = tray.app_handle();
                                if let Some(win) = app.get_webview_window("main") {
                                    let _ = win.unminimize();
                                    let _ = win.show();
                                    let _ = win.set_focus();
                                }
                            }
                        });
                    if let Some(icon) = app.default_window_icon().cloned() {
                        builder = builder.icon(icon);
                    }
                    if builder.build(app).is_ok() {
                        app.state::<TrayState>()
                            .available
                            .store(true, Ordering::Relaxed);
                    }
                }
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let tray_available = app
                    .try_state::<TrayState>()
                    .map(|s| s.available.load(Ordering::Relaxed))
                    .unwrap_or(false);
                if tray_available && host_server::should_minimize_to_tray(app) {
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            runner::launch_local_agent,
            runner::stop_local_agent,
            git_ops::check_git_repo,
            git_ops::prepare_task_worktree,
            git_ops::clone_git_repo,
            git_ops::pick_folder,
            git_ops::open_local_folder,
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
