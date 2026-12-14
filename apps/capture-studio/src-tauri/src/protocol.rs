//! Per-user `cvcap://` URL scheme registration (`HKCU\Software\Classes\cvcap`).
//!
//! Uses `reg.exe` on Windows so per-user protocol registration requires zero elevation
//! and zero extra Cargo dependencies.

use std::path::Path;

#[cfg(target_os = "windows")]
use std::os::windows::process::CommandExt;

#[cfg(target_os = "windows")]
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

pub fn format_open_command(exe_path: &Path) -> String {
    let exe_str = exe_path.to_string_lossy();
    format!("\"{exe_str}\" \"%1\"")
}

pub fn format_default_icon(exe_path: &Path) -> String {
    let exe_str = exe_path.to_string_lossy();
    format!("{exe_str},0")
}

#[cfg(target_os = "windows")]
fn run_reg(args: &[&str]) -> Result<String, String> {
    let mut cmd = std::process::Command::new("reg.exe");
    cmd.args(args)
        .creation_flags(CREATE_NO_WINDOW);
    let output = cmd
        .output()
        .map_err(|e| format!("Failed to invoke reg.exe: {e}"))?;
    if output.status.success() {
        Ok(String::from_utf8_lossy(&output.stdout).to_string())
    } else {
        Err(format!(
            "reg.exe {:?} failed ({}): {}",
            args,
            output.status,
            String::from_utf8_lossy(&output.stderr).trim()
        ))
    }
}

#[cfg(target_os = "windows")]
pub fn register_cvcap_protocol(exe_path: &Path) -> Result<(), String> {
    let cmd_value = format_open_command(exe_path);
    let icon_value = format_default_icon(exe_path);

    run_reg(&[
        "add",
        r"HKCU\Software\Classes\cvcap",
        "/ve",
        "/d",
        "URL:ClickCapture Shotlist Protocol",
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\cvcap",
        "/v",
        "URL Protocol",
        "/t",
        "REG_SZ",
        "/d",
        "",
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\cvcap\DefaultIcon",
        "/ve",
        "/d",
        &icon_value,
        "/f",
    ])?;
    run_reg(&[
        "add",
        r"HKCU\Software\Classes\cvcap\shell\open\command",
        "/ve",
        "/d",
        &cmd_value,
        "/f",
    ])?;
    Ok(())
}

#[cfg(target_os = "windows")]
pub fn is_cvcap_protocol_registered(exe_path: &Path) -> Result<bool, String> {
    let expected = format_open_command(exe_path).to_ascii_lowercase();
    match run_reg(&[
        "query",
        r"HKCU\Software\Classes\cvcap\shell\open\command",
        "/ve",
    ]) {
        Ok(stdout) => Ok(stdout.to_ascii_lowercase().contains(&expected)),
        Err(_) => Ok(false),
    }
}

#[cfg(not(target_os = "windows"))]
pub fn register_cvcap_protocol(_exe_path: &Path) -> Result<(), String> {
    Ok(())
}

#[cfg(not(target_os = "windows"))]
pub fn is_cvcap_protocol_registered(_exe_path: &Path) -> Result<bool, String> {
    Ok(false)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn protocol_command_quotes_executable_and_deeplink_arg() {
        let p = PathBuf::from(r"C:\Program Files\ClickCapture\ClickCapture.exe");
        assert_eq!(
            format_open_command(&p),
            r#""C:\Program Files\ClickCapture\ClickCapture.exe" "%1""#
        );
        assert_eq!(
            format_default_icon(&p),
            r"C:\Program Files\ClickCapture\ClickCapture.exe,0"
        );
    }
}
