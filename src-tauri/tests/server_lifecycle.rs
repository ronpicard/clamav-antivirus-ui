//! Starts the real Node helper through `ServerHandle`, then checks that it is
//! gone after shutdown. Skipped when the client has not been built or the
//! helper's npm packages are not installed.

use std::path::Path;
use std::time::Duration;

use clamav_control_lib::features::server::{await_health, ServerHandle};

#[tokio::test]
async fn helper_starts_and_stops_with_its_handle() {
    let repo = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
    if !repo.join("client/dist").exists() || !repo.join("server/node_modules").exists() {
        eprintln!("client/dist or server/node_modules missing — skipping");
        return;
    }
    let tmp = tempfile::tempdir().unwrap();
    let port = std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port();

    let handle = ServerHandle::start(
        repo,
        &tmp.path().join("scan"),
        &tmp.path().join("quarantine"),
        &tmp.path().join("server.log"),
        port,
        port,
    )
    .unwrap();
    await_health(port).await.unwrap();

    let started = std::time::Instant::now();
    handle.shutdown();

    assert!(
        started.elapsed() < Duration::from_millis(1500),
        "the helper should exit by itself instead of being killed"
    );
    assert!(std::net::TcpStream::connect(("127.0.0.1", port)).is_err());
}
