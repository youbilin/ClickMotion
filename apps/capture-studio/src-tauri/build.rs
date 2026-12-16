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
    "capture_revert_shot",
    "capture_reject_shot",
    "capture_list_recent",
    "capture_open_package",
    "capture_save_edit",
    "capture_asr_status",
    "capture_download_asr_model",
    "capture_transcribe_audio",
    "capture_auto_trim_silences",
    "capture_portrait_status",
    "capture_download_portrait_model",
    "capture_preview_frame",
    "capture_read_ffv1_frame",
    "capture_close_preview",
    "capture_recluster_zooms",
    "capture_export_mp4",
    "capture_export_gif",
    "capture_handoff_cvcap",
    "capture_reveal_path",
    "capture_quit_app",
];

fn main() {
    // Rust's self-contained GNU runtime uses SEH. Some MinGW C++ toolchains
    // use SJLJ instead and require their own unwinder for Signalsmith.
    if std::env::var("TARGET").is_ok_and(|t| t.ends_with("windows-gnu")) {
        let cxx = std::env::var_os("CXX").unwrap_or_else(|| "g++".into());
        for name in ["libstdc++.dll.a", "libgcc_s.a"] {
            if let Ok(out) = std::process::Command::new(&cxx)
                .arg(format!("-print-file-name={name}"))
                .output()
            {
                let path = String::from_utf8_lossy(&out.stdout);
                if std::path::Path::new(path.trim()).is_file() {
                    println!("cargo:rustc-link-arg={}", path.trim());
                }
            }
        }
    }
    tauri_build::try_build(
        tauri_build::Attributes::new()
            .app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)),
    )
    .expect("Failed to build ClickCapture command permissions");
}
