# Linken Linux Desktop App (Apache-2.0)

Free open-source Tauri 2 desktop shell for Ubuntu, Debian (`.deb`), and portable Linux (`.AppImage`), wrapping the Linken 3D Realm HUD (`ui/`) and delegating native security boundaries to `character-kit-core`.

| Artifact | Target | Architecture | Source / Command |
|---|---|---|---|
| **AppImage** | Portable x86_64 and arm64 Linux | `x64`, `arm64` | [GitHub Releases](https://github.com/Colorado-Startups/linken/releases) |
| **Debian Package** | Ubuntu 22.04+ / Debian 12+ | `amd64`, `arm64` | `sudo apt install ./Linken_*.deb` |
| **Local Tests** | Rust 1.94+ | host | `cargo +1.94.0 test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml` |

## Architecture

- **Frontend (`../../ui`)**: Serves the existing Apache-2.0 Linken 3D Realm HUD (`ui/index.html`) plus the isolated approval modal (`ui/approve.html`).
- **Native Core (`character-kit-core` v1.1.1)**:
  - **Keyring `AllowlistStore`**: Stores allowlisted credentials (`linkedin-token`, `app-secret`) via Linux Secret Service (`keyring` 4.2.0) and isolates OAuth provider tokens outside IPC.
  - **OAuth 2.0 PKCE + GitHub Device Flow**: Ephemeral `127.0.0.1` loopback PKCE (`oauth::Flow`) and fine-grained GitHub App Device Flow (`github::GitHubAuth`).
  - **Cloudflare Workers + Bundle Deploy**: Verified `Bundle` multipart deploys via `cloudflare::Api` gated behind `ApprovalGate`.
  - **Approval Modal Isolation**: `capabilities/approve.json` restricts `approve-*` windows exclusively to `core:event:allow-listen`, `core:event:allow-unlisten`, `allow-approve-ready`, and `allow-approve-answer`.
  - **Atomic Files & Bounded State**: `files::validate_save_name`, `files::write_atomic` (`0o600`), and `state::StateStore`.

## Build & Run on Linux

1. Install WebKitGTK and Tauri system dependencies on Ubuntu/Debian:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libxdo-dev libssl-dev libgtk-3-dev patchelf libfuse2t64
```

2. Run the native Rust test suite:

```bash
cargo +1.94.0 test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml
```

3. Build `.deb` and `.AppImage` bundles:

```bash
cd desktop-linux
npx --yes "@tauri-apps/cli@2.13.0" build --bundles deb,appimage -- --locked
```
