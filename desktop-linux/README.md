# Linken Linux Desktop App (Apache-2.0)

Free open-source Tauri 2 desktop shell for Ubuntu, Debian (`.deb`), and portable Linux (`.AppImage`), providing a self-contained setup and control UI (`desktop-linux/dist/`) and delegating native security boundaries to `character-kit-core`. This page documents source builds only; it does not claim that a Linux binary download is currently attached to a release.

| Artifact | Target | Architecture | How obtained |
|---|---|---|---|
| **AppImage** | Portable x86_64 and arm64 Linux | `x64`, `arm64` | Build from source below; no release binary is claimed here |
| **Debian Package** | Ubuntu 22.04+ / Debian 12+ | `amd64`, `arm64` | Build from source below; no release binary is claimed here |
| **Local Tests** | Rust 1.94+ | host | `cargo +1.94.0 test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml` |

| Proof boundary | Meaning |
|---|---|
| Post-tag shell evidence `#282` | A Worker health-smoke check, not proof of the full Linux desktop game/HUD flow |
| Full Linux proof still required | Install, launch, approve or cancel in the UI, play the game/HUD path, update, recover, and remove it as a Linux user would |

## Architecture

- **Frontend (`desktop-linux/dist/`)**: Serves the self-contained Apache-2.0 desktop setup/control UI (`index.html`, `app.js`, `styles.css`) plus the isolated approval modal (`approve.html`, `approve.js`) over Tauri IPC under a strict CSP.
- **Native Core (`character-kit-core` v1.1.1)**:
  - **Keyring `AllowlistStore`**: Stores write-only allowlisted credentials (`linkedin-token`, `app-secret`) via Linux Secret Service (`keyring` 4.2.0) with `READABLE_SECRETS = &[]`, isolating OAuth provider tokens outside IPC.
  - **OAuth 2.0 PKCE + GitHub Device Flow**: Ephemeral `127.0.0.1` loopback PKCE (`oauth::Flow`) restricted to configured providers and fine-grained GitHub App Device Flow (`github::GitHubAuth`).
  - **Cloudflare Workers + Pinned Bundle Deploy**: Compile-time pinned `Bundle` multipart deploys via `cloudflare::Api` gated behind `ApprovalGate`.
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

3. Build the `.deb` and `.AppImage` targets configured in `desktop-linux/src-tauri/tauri.conf.json`:

```bash
cd desktop-linux
npx --yes "@tauri-apps/cli@2.13.0" build --bundles deb,appimage -- --locked
```
