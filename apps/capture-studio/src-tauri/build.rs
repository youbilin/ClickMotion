const COMMANDS: &[&str] = &[
    "capture_ping",
    "capture_get_config",
    "capture_set_config",
    "capture_pick_workspace_dir",
    "capture_open_workspace_folder",
    "capture_list_targets",
    "capture_open_selector",
    "capture_cancel_selector",
    "capture_confirm_target",
    "capture_start",
    "capture_pause",
    "capture_resume",
    "capture_retake",
    "capture_stop",
    "capture_get_status",
    "capture_start_hud_drag",
    "capture_start_teleprompter_drag",
    "capture_teleprompter_show",
    "capture_teleprompter_hide",
    "capture_teleprompter_state",
    "capture_load_shotlist",
    "capture_pick_shotlist_file",
    "capture_pick_cvcap_dir",
    "capture_approve_shot",
    "capture_reject_shot",
    "capture_list_recent",
    "capture_open_package",
    "capture_save_edit",
    "capture_preview_frame",
    "capture_close_preview",
    "capture_recluster_zooms",
    "capture_export_mp4",
    "capture_export_gif",
    "capture_handoff_cvcap",
    "capture_reveal_path",
    "capture_quit_app",
];

fn main() {
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Failed to build ClickCapture command permissions");
}
