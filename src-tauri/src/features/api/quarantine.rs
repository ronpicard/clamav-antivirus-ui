//! Native port of `GET /api/quarantine` — list quarantined files.
//!
//! Mirrors `server/features/quarantine.js`: ensure the quarantine directory
//! exists, list its entries except OS metadata files, return
//! name/path/size plus what the helper recorded when the file was quarantined
//! (threat, original path, time; see `server/features/quarantine-records.js`), sorted by `quarantinedAt` descending.

use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::State;
use axum::routing::get;
use axum::{Json, Router};
use serde::Serialize;
use serde_json::json;

use super::error::{ApiError, ApiResult};
use super::state::AppState;

/// Files the OS drops into folders. Any other dotfile is a quarantined item.
const OS_METADATA_FILES: [&str; 2] = [".DS_Store", ".localized"];

const RECORDS_BASENAME: &str = ".clamav-gui-quarantine.json";

#[derive(Serialize)]
struct QuarantineEntry {
    name: String,
    path: String,
    size: u64,
    #[serde(rename = "quarantinedAt")]
    quarantined_at: f64,
    threat: serde_json::Value,
    #[serde(rename = "originalPath")]
    original_path: serde_json::Value,
}

async fn list(State(state): State<AppState>) -> ApiResult<Json<serde_json::Value>> {
    let dir = &state.quarantine_dir;
    tokio::fs::create_dir_all(dir).await.map_err(|e| {
        ApiError::Internal(format!("create {}: {e}", dir.display()))
    })?;

    let mut read = match tokio::fs::read_dir(dir).await {
        Ok(r) => r,
        Err(e) => return Err(ApiError::Internal(format!("read {}: {e}", dir.display()))),
    };

    // Missing or unreadable records only mean less detail, so they are not an error.
    let records: serde_json::Value = tokio::fs::read_to_string(state.scan_root.join(RECORDS_BASENAME))
        .await
        .ok()
        .and_then(|raw| serde_json::from_str(&raw).ok())
        .unwrap_or_default();

    let mut items: Vec<QuarantineEntry> = Vec::new();
    while let Some(entry) = read.next_entry().await.map_err(|e| {
        ApiError::Internal(format!("read entry: {e}"))
    })? {
        let name_os = entry.file_name();
        let name = name_os.to_string_lossy().into_owned();
        if OS_METADATA_FILES.contains(&name.as_str()) {
            continue;
        }
        let full = entry.path();
        let Ok(meta) = entry.metadata().await else {
            continue;
        };
        let mtime_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_secs_f64() * 1000.0)
            .unwrap_or_else(|| {
                SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_secs_f64() * 1000.0)
                    .unwrap_or(0.0)
            });
        let record = &records[name.as_str()];
        items.push(QuarantineEntry {
            threat: record["threat"].clone(),
            original_path: record["originalPath"].clone(),
            quarantined_at: record["quarantinedAt"].as_f64().unwrap_or(mtime_ms),
            name,
            path: full.to_string_lossy().into_owned(),
            size: meta.len(),
        });
    }

    items.sort_by(|a, b| b.quarantined_at.total_cmp(&a.quarantined_at));

    Ok(Json(json!({
        "dir": dir.to_string_lossy(),
        "items": items,
    })))
}

pub fn routes() -> Router<AppState> {
    Router::new().route("/quarantine", get(list))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::time::Duration;

    async fn list_body(state: AppState) -> serde_json::Value {
        let Json(body) = list(State(state)).await.unwrap();
        body
    }

    #[tokio::test]
    async fn list_creates_missing_quarantine_dir_and_returns_empty() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(tmp.path());
        assert!(!state.quarantine_dir.exists());

        let body = list_body(state.clone()).await;

        assert!(state.quarantine_dir.is_dir());
        assert_eq!(body["dir"], state.quarantine_dir.to_string_lossy().as_ref());
        assert_eq!(body["items"].as_array().unwrap().len(), 0);
    }

    #[tokio::test]
    async fn list_skips_os_metadata_and_reports_size() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(tmp.path());
        std::fs::create_dir_all(&state.quarantine_dir).unwrap();
        std::fs::write(state.quarantine_dir.join("evil.bin"), b"12345").unwrap();
        std::fs::write(state.quarantine_dir.join(".DS_Store"), b"junk").unwrap();

        let body = list_body(state).await;

        let items = body["items"].as_array().unwrap();
        assert_eq!(items.len(), 1);
        assert_eq!(items[0]["name"], "evil.bin");
        assert_eq!(items[0]["size"], 5);
        assert!(items[0]["quarantinedAt"].as_f64().unwrap() > 0.0);
    }

    #[tokio::test]
    async fn list_shows_quarantined_dotfiles() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(tmp.path());
        std::fs::create_dir_all(&state.quarantine_dir).unwrap();
        std::fs::write(state.quarantine_dir.join(".hidden-malware"), b"x").unwrap();

        let body = list_body(state).await;

        assert_eq!(body["items"][0]["name"], ".hidden-malware");
    }

    #[tokio::test]
    async fn list_includes_what_the_helper_recorded() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(tmp.path());
        std::fs::create_dir_all(&state.quarantine_dir).unwrap();
        std::fs::create_dir_all(&state.scan_root).unwrap();
        std::fs::write(state.quarantine_dir.join("evil.bin"), b"x").unwrap();
        std::fs::write(state.quarantine_dir.join("unknown.bin"), b"x").unwrap();
        std::fs::write(
            state.scan_root.join(RECORDS_BASENAME),
            r#"{"evil.bin":{"threat":"Eicar","originalPath":"/home/me/evil.bin","quarantinedAt":4102444800000}}"#,
        )
        .unwrap();

        let body = list_body(state).await;

        assert_eq!(body["items"][0]["threat"], "Eicar");
        assert_eq!(body["items"][0]["originalPath"], "/home/me/evil.bin");
        assert_eq!(body["items"][0]["quarantinedAt"], 4_102_444_800_000.0);
        assert!(body["items"][1]["threat"].is_null());
    }

    #[tokio::test]
    async fn list_sorts_newest_first() {
        let tmp = tempfile::tempdir().unwrap();
        let state = AppState::for_tests(tmp.path());
        std::fs::create_dir_all(&state.quarantine_dir).unwrap();
        let older = state.quarantine_dir.join("older.bin");
        let newer = state.quarantine_dir.join("newer.bin");
        std::fs::write(&older, b"a").unwrap();
        std::fs::write(&newer, b"b").unwrap();
        let now = SystemTime::now();
        std::fs::File::options()
            .write(true)
            .open(&older)
            .unwrap()
            .set_modified(now - Duration::from_secs(3600))
            .unwrap();
        std::fs::File::options()
            .write(true)
            .open(&newer)
            .unwrap()
            .set_modified(now)
            .unwrap();

        let body = list_body(state).await;

        let names: Vec<&str> = body["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|i| i["name"].as_str().unwrap())
            .collect();
        assert_eq!(names, ["newer.bin", "older.bin"]);
    }
}
