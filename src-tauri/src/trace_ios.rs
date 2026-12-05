//! iOS stand-in for the traceroute / MTR engine (trippy needs raw sockets, which iOS does not give apps).

use crate::Jobs;
use tauri::ipc::Channel;

#[tauri::command]
pub async fn trace(
    _jobs: tauri::State<'_, Jobs>,
    _job_id: u32,
    _opts: serde_json::Value,
    _on_event: Channel<serde_json::Value>,
) -> Result<(), String> {
    Err("Traceroute and MTR are not available on iPhone yet.".into())
}
