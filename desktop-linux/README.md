# Linken Linux Desktop App (Apache-2.0)

Free open-source Tauri 2 desktop shell for Linux (`.flatpak`, `.deb`, and `.AppImage`). It stages the playable **3-Adventure Lightbringer's Realm HUD** (`ui/` + `desktop-linux/dist/desktop-api.js`) alongside the collapsible **Vault & Setup** drawer and isolated approval modal (`approve.html`), delegating native security boundaries to `character-kit-core`.

| Artifact | Target | Architecture | Availability |
|---|---|---|---|
| **Flatpak** (`org.coloradostartups.linken`) | Any Linux with Flatpak + Flathub (`org.gnome.Platform//51`) | `x86_64`, `aarch64` | **Recommended**: live and verified end-to-end on [Release `v1.6.1`](https://github.com/Colorado-Startups/linken/releases/tag/v1.6.1); `v1.5.2` attaches `.mcpb` only |
| **Debian Package** (`.deb`) | Ubuntu 22.04+ / Debian 12+ | `amd64`, `arm64` | Live and verified end-to-end on [Release `v1.6.1`](https://github.com/Colorado-Startups/linken/releases/tag/v1.6.1); `v1.5.2` attaches `.mcpb` only |
| **AppImage** (`.AppImage`) | Portable Linux | `x86_64`, `aarch64` | Live and verified end-to-end on [Release `v1.6.1`](https://github.com/Colorado-Startups/linken/releases/tag/v1.6.1) (GStreamer media framework bundled; `#336` fixed) |
| **Desktop Extension** (`.mcpb`) | Claude Desktop / MCP hosts | universal | Attached atomically on [Release `v1.6.1`](https://github.com/Colorado-Startups/linken/releases/tag/v1.6.1) (`linken-v1.6.1.mcpb`; `#337` fixed) |
| **Checksums** (`SHA256SUMS-*.txt`) | Verification | `x64`, `arm64`, `mcpb` | Attached beside `.deb`, `.AppImage`, `.flatpak`, `.mcpb`, manifest, and metainfo on `v1.6.1` |

| Proof boundary | Meaning |
|---|---|
| Release `v1.6.1` | Immutable release attaching all `12` assets (Linux `.flatpak`, `.deb`, `.AppImage`, `linken-v1.6.1.mcpb`, `SHA256SUMS-x64.txt`, `SHA256SUMS-arm64.txt`, `SHA256SUMS-mcpb.txt`, manifest, and metainfo). Clean Ubuntu 26.04.1 LTS walkthrough passed `16/16` checks across `flatpak,deb,appimage` with `mode=600` state and non-blank HUD screenshots (`#336`, `#337` fixed; decorative video loop poster/codec tracked in [#339](https://github.com/Colorado-Startups/linken/issues/339)) |
| Release `v1.6.0` | Immutable release preserved unchanged (superseded by `v1.6.1` for `#336` and `#337`) |
| Release `v1.5.2` | Preserved unchanged; attaches `linken-v1.5.2.mcpb` only (no Linux desktop bundles) |
| Desktop HUD scope | Runs all 3 Adventures locally with safe rehearsal and Guided checklists; live LinkedIn API publishing still uses `LINKEN_HELPER_CMD` and the Human Publish Gate |

## Verify Checksums

Before installing any downloaded artifact or CI bundle, verify its digest:

```bash
sha256sum -c SHA256SUMS-x64.txt   # or SHA256SUMS-arm64.txt
```

## Install

### Flatpak (recommended sandboxed route)

```bash
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user ./Linken_<version>_<arch>.flatpak
flatpak run org.coloradostartups.linken
```

### Debian / Ubuntu (`.deb`)

```bash
sudo apt-get install -y ./Linken_<version>_<arch>.deb
linken-desktop
```

### AppImage (portable, with FUSE fallback)

```bash
chmod +x ./Linken_<version>_<arch>.AppImage
./Linken_<version>_<arch>.AppImage
```

If your host or container lacks FUSE (`No suitable fusermount binary found` or `fuse: device not found`), run without FUSE:

```bash
APPIMAGE_EXTRACT_AND_RUN=1 ./Linken_<version>_<arch>.AppImage
```

Or extract explicitly once:

```bash
./Linken_<version>_<arch>.AppImage --appimage-extract
./squashfs-root/AppRun
```

## Update (Retaining Local State)

State stays separate from the app binary in `linken-state.json` (mode `0600`).

| Format | State Path | Update Command |
|---|---|---|
| Flatpak | `~/.var/app/org.coloradostartups.linken/data/org.coloradostartups.linken/linken-state.json` | `flatpak install --user --reinstall ./Linken_<new>_<arch>.flatpak` |
| `.deb` | `~/.local/share/org.coloradostartups.linken/linken-state.json` | `sudo apt-get install -y ./Linken_<new>_<arch>.deb` |
| AppImage | `~/.local/share/org.coloradostartups.linken/linken-state.json` | Replace the `.AppImage` file and run the new binary |

## Recovery

| Issue | Recovery |
|---|---|
| Corrupt `linken-state.json` | The HUD boots into safe recovery mode and shows a warning in **Vault & Setup**. Click **Reset Local State** or delete `linken-state.json` and relaunch. |
| Halt Guard active | Writes pause until you review the warning and reset local state (or remove `~/.linken/halt` when using the Node CLI route). |
| Secret Service locked or absent | Unlock your desktop keyring (`gnome-keyring` / `kwallet`) so `org.freedesktop.secrets` answers; the HUD stays playable in local sandbox mode without a stored key. |
| Blank WebKitGTK window / headless CI | Launch with `WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1`. |

## Removal / Uninstall

| Format | Remove App | Remove User Data |
|---|---|---|
| Flatpak | `flatpak uninstall --user org.coloradostartups.linken` | Add `--delete-data` to the command above |
| `.deb` | `sudo apt-get purge -y linken` | `rm -rf ~/.local/share/org.coloradostartups.linken` |
| AppImage | Delete the `.AppImage` (and `squashfs-root/` if extracted) | `rm -rf ~/.local/share/org.coloradostartups.linken` |

If you stored credentials in Linux Secret Service, clear them in **Vault & Setup** (**Clear All**) before uninstalling, or delete the `org.coloradostartups.linken` entries in your keyring manager.

## Architecture

- **Staged HUD (`tools/stage-linux-hud.ts` -> `desktop-linux/dist-stage/`)**: Combines the playable 3-Adventure HUD (`ui/`), `desktop-linux/dist/desktop-api.js` (local API bridge over `state_load`/`state_save`/`secret_has`), the collapsible **Vault & Setup** drawer, and the isolated approval modal (`approve.html`, `approve.js`). Watch Open links normalize regional and mobile LinkedIn hostnames to `www.linkedin.com` matching the explicit non-wildcard `opener:allow-open-url` allowlist (`#327`, PR `#331`).
- **Base Shell (`desktop-linux/dist/`)**: Keeps the standalone Apache-2.0 setup/control UI intact alongside the staged config (`desktop-linux/src-tauri/tauri.stage.conf.json`).
- **Native Core (`character-kit-core` v1.1.1)**:
  - **Keyring `AllowlistStore`**: Write-only allowlisted credentials (`linkedin-token`, `app-secret`) via Linux Secret Service (`keyring` 4.2.0) with `READABLE_SECRETS = &[]`.
  - **OAuth 2.0 PKCE + GitHub Device Flow**: Ephemeral `127.0.0.1` loopback PKCE (`oauth::Flow`) and fine-grained GitHub App Device Flow (`github::GitHubAuth`).
  - **Cloudflare Workers + Pinned Bundle Deploy**: Compile-time pinned health-smoke `Bundle` multipart deploys via `cloudflare::Api` gated behind `ApprovalGate`.
  - **Approval Modal Isolation**: `capabilities/approve.json` restricts `approve-*` windows exclusively to `core:event:allow-listen`, `core:event:allow-unlisten`, `allow-approve-ready`, and `allow-approve-answer`. `approve.js` verifies `view.payload` SHA-256 client-side, delays arming Approve by `400 ms`, defaults focus to Cancel, binds `Escape` to cancel, and guards against early-cancel races (`#322`, PR `#329`).
  - **Atomic Files & Bounded State**: `files::validate_save_name`, `files::write_atomic` (`0o600`), and `state::StateStore`. `desktop-api.js` caps stored queues (`200` notifications, `200` company comments, `500` group events), checks the UTF-8 `128 KiB` limit before saving, and isolates draft mutations with rollback on save failure (`#325`, PR `#330`).

## Build from Source on Linux

1. Install WebKitGTK, Tauri, and Flatpak build dependencies on Ubuntu/Debian:

```bash
sudo apt-get update
sudo apt-get install -y --no-install-recommends \
  libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev \
  libxdo-dev libssl-dev libgtk-3-dev patchelf libfuse2t64 \
  flatpak flatpak-builder appstream
```

2. Run the native Rust unit tests:

```bash
cargo +1.94.0 test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml
```

3. Stage the 3-Adventure HUD and build `.deb` + `.AppImage`:

```bash
node tools/stage-linux-hud.ts
cd desktop-linux
npx --yes "@tauri-apps/cli@2.13.0" build --bundles deb,appimage --config src-tauri/tauri.stage.conf.json -- --locked
```

4. Validate AppStream metadata and build the `.flatpak` bundle locally:

```bash
appstreamcli validate --no-net --explain desktop-linux/flatpak/org.coloradostartups.linken.metainfo.xml
mkdir -p desktop-linux/flatpak/stage
dpkg-deb -x desktop-linux/src-tauri/target/release/bundle/deb/*.deb desktop-linux/flatpak/stage
flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak-builder --user --force-clean --disable-rofiles-fuse --install-deps-from=flathub \
  --repo=/tmp/linken-fp-repo /tmp/linken-fp-build \
  desktop-linux/flatpak/org.coloradostartups.linken.yml
flatpak build-bundle --runtime-repo=https://dl.flathub.org/repo/flathub.flatpakrepo \
  /tmp/linken-fp-repo Linken_1.6.1_$(uname -m).flatpak org.coloradostartups.linken
```
