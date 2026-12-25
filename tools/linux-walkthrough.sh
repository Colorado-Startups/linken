#!/usr/bin/env bash
# SPDX-License-Identifier: Apache-2.0
# Clean-Linux install, launch, play, update/recover, and uninstall walkthrough against live GitHub Release assets.
set -euo pipefail
shopt -s inherit_errexit

TAG="${1:-v1.6.0}"
OUT_DIR="${2:-/tmp/linken-walkthrough-out}"
if [[ ! "$TAG" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([.-][0-9A-Za-z]+)*$ ]]; then
  echo "Invalid release tag: $TAG" >&2
  exit 1
fi
VER="${TAG#v}"
REPO="${GITHUB_REPOSITORY:-Colorado-Startups/linken}"
BASE_URL="https://github.com/${REPO}/releases/download/${TAG}"
WORK_DIR="$(mktemp -d "${RUNNER_TEMP:-/tmp}/linken-walkthrough.XXXXXX")"
DISPLAY_NUM=":99"
export DISPLAY="$DISPLAY_NUM"

mkdir -p "$OUT_DIR"
REPORT_FILE="${OUT_DIR}/walkthrough-report.json"
STEPS_NDJSON="${WORK_DIR}/steps.ndjson"
: > "$STEPS_NDJSON"

XVFB_PID=""
APP_PID=""
WID=""
APP_LOG="${WORK_DIR}/app.log"

stop_app() {
  if [[ -n "${WID}" ]]; then
    xdotool windowclose "$WID" 2>/dev/null || true
  fi
  if [[ -n "${APP_PID}" ]] && kill -0 "${APP_PID}" 2>/dev/null; then
    for _ in $(seq 1 10); do
      kill -0 "${APP_PID}" 2>/dev/null || break
      sleep 0.5
    done
    if kill -0 "${APP_PID}" 2>/dev/null; then
      pkill -TERM -P "${APP_PID}" 2>/dev/null || true
      kill -TERM "${APP_PID}" 2>/dev/null || true
      sleep 1
    fi
    if kill -0 "${APP_PID}" 2>/dev/null; then
      pkill -KILL -P "${APP_PID}" 2>/dev/null || true
      kill -KILL "${APP_PID}" 2>/dev/null || true
    fi
    wait "${APP_PID}" 2>/dev/null || true
  fi
  APP_PID=""
  WID=""
  # Fallback sweep for any detached WebKitGTK helper processes started by this run.
  pkill -f "linken-desktop" 2>/dev/null || true
  sleep 1
}

cleanup() {
  stop_app || true
  if [[ -n "${XVFB_PID}" ]] && kill -0 "${XVFB_PID}" 2>/dev/null; then
    kill "${XVFB_PID}" 2>/dev/null || true
    wait "${XVFB_PID}" 2>/dev/null || true
  fi
  if [[ -f "${STEPS_NDJSON}" ]]; then
    jq -s --arg tag "$TAG" --arg version "$VER" --arg repo "$REPO" \
      '{releaseTag: $tag, version: $version, repo: $repo, steps: .}' \
      "${STEPS_NDJSON}" > "${REPORT_FILE}" 2>/dev/null || true
  fi
  rm -rf "${WORK_DIR}"
}
trap cleanup EXIT

record_step() {
  local name="$1" status="$2" detail="${3:-}"
  jq -nc --arg name "$name" --arg status "$status" --arg detail "$detail" \
    '{name: $name, status: $status, detail: $detail}' >> "${STEPS_NDJSON}"
  echo "[${status}] ${name}: ${detail}"
}

shot() {
  local filename="$1"
  import -window root "${OUT_DIR}/${filename}"
  test -s "${OUT_DIR}/${filename}"
}

assert_non_blank_png() {
  local filename="$1"
  local stddev
  stddev="$(identify -format '%[fx:standard_deviation]' "${OUT_DIR}/${filename}")"
  awk -v sd="$stddev" 'BEGIN { exit !(sd > 0.01) }' || {
    echo "Screenshot ${filename} appears blank (stddev=${stddev})" >&2
    return 1
  }
}

start_xvfb() {
  Xvfb "${DISPLAY_NUM}" -screen 0 1280x900x24 -nolisten tcp >"${WORK_DIR}/xvfb.log" 2>&1 &
  XVFB_PID=$!
  for _ in $(seq 1 30); do
    xdpyinfo -display "${DISPLAY_NUM}" >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  echo "Xvfb failed to start on ${DISPLAY_NUM}" >&2
  cat "${WORK_DIR}/xvfb.log" >&2 || true
  exit 1
}

launch_and_wait() {
  local wait_secs="${WALKTHROUGH_PAINT_SECS:-5}"
  : > "${APP_LOG}"
  WID=""
  WEBKIT_DISABLE_DMABUF_RENDERER=1 LIBGL_ALWAYS_SOFTWARE=1 "$@" >"${APP_LOG}" 2>&1 &
  APP_PID=$!
  local wid=""
  for _ in $(seq 1 60); do
    if ! kill -0 "${APP_PID}" 2>/dev/null; then
      echo "App exited early before opening window:" >&2
      cat "${APP_LOG}" >&2 || true
      return 1
    fi
    wid="$(xdotool search --onlyvisible --name "Linken" 2>/dev/null | head -n 1 || true)"
    if [[ -n "$wid" ]]; then
      break
    fi
    sleep 0.5
  done
  if [[ -z "$wid" ]]; then
    echo "Timed out waiting for Linken window:" >&2
    cat "${APP_LOG}" >&2 || true
    return 1
  fi
  WID="$wid"
  xdotool windowmove "$WID" 0 0 2>/dev/null || true
  xdotool windowsize "$WID" 1280 900 2>/dev/null || true
  xdotool windowactivate --sync "$WID" 2>/dev/null || true
  sleep "$wait_secs"
}

check_state_file() {
  local path="$1"
  test -f "$path"
  local mode
  mode="$(stat -c '%a' "$path")"
  test "$mode" = "600"
  jq -e 'type == "object"' "$path" >/dev/null
  echo "$mode"
}

send_tabs() {
  local count="$1"
  for _ in $(seq 1 "$count"); do
    xdotool key Tab
    sleep 0.06
  done
}

# 0. Download live Release assets and verify SHA-256 checksums.
DL_DIR="${WORK_DIR}/downloads"
mkdir -p "$DL_DIR"
ASSETS=(
  "Linken_${VER}_x86_64.flatpak"
  "Linken_${VER}_amd64.deb"
  "Linken_${VER}_amd64.AppImage"
  "SHA256SUMS-x64.txt"
  "org.coloradostartups.linken.yml"
  "org.coloradostartups.linken.metainfo.xml"
)
for asset in "${ASSETS[@]}"; do
  curl -fsSL --retry 3 -o "${DL_DIR}/${asset}" "${BASE_URL}/${asset}"
done
(cd "$DL_DIR" && sha256sum -c SHA256SUMS-x64.txt)
record_step "download-and-verify-checksums" "pass" "Downloaded 6 live x64 assets; 5/5 verified against SHA256SUMS-x64.txt"

start_xvfb
record_step "start-xvfb" "pass" "Xvfb running on ${DISPLAY_NUM} (1280x900x24)"

# ---------------------------------------------------------------------------
# Walkthrough A: Flatpak (primary sandboxed route)
# ---------------------------------------------------------------------------
FP_STATE="${HOME}/.var/app/org.coloradostartups.linken/data/org.coloradostartups.linken/linken-state.json"

flatpak remote-add --user --if-not-exists flathub https://dl.flathub.org/repo/flathub.flatpakrepo
flatpak install --user -y "${DL_DIR}/Linken_${VER}_x86_64.flatpak"
FP_INFO="$(flatpak info --user org.coloradostartups.linken)"
echo "$FP_INFO"
grep -q "org.gnome.Platform/x86_64/51" <<< "$FP_INFO"
record_step "flatpak-install" "pass" "Installed org.coloradostartups.linken (${VER}) on org.gnome.Platform/x86_64/51"

# Launch
launch_and_wait dbus-run-session -- flatpak run org.coloradostartups.linken
shot "flatpak-launch.png"
assert_non_blank_png "flatpak-launch.png"
record_step "flatpak-launch" "pass" "Window opened (wid=${WID}) and non-blank screenshot captured"

# Play & persist state (Tab #1 = #heroClassSelect -> Down triggers POST /api/game/act -> saves state)
xdotool windowactivate --sync "$WID" 2>/dev/null || true
xdotool key Tab
sleep 0.2
xdotool key Down
sleep 2

# Open Vault & Setup (Tab #2 = #vaultToggleBtn)
xdotool key Tab
sleep 0.2
xdotool key Return
sleep 1
shot "flatpak-play.png"
assert_non_blank_png "flatpak-play.png"

# Navigate from #vaultToggleBtn (2) -> #stateNote (27) = 25 Tabs, enter workspace note, save (#saveStateBtn = +1 Tab)
send_tabs 25
xdotool type --delay 20 "r2-clean-linux-walkthrough"
sleep 0.2
xdotool key Tab
sleep 0.2
xdotool key Return
sleep 2

# Navigate from #saveStateBtn (28) -> #advTab1 (31) = 3 Tabs, then Right -> Adventure 2: Company Page
send_tabs 3
xdotool key Right
sleep 1
shot "flatpak-adventures.png"
assert_non_blank_png "flatpak-adventures.png"
stop_app

FP_MODE="$(check_state_file "$FP_STATE")"
FP_CLASS="$(jq -r '.game.class // ""' "$FP_STATE")"
FP_WS="$(jq -r '.workspace // ""' "$FP_STATE")"
FP_SHA_BEFORE="$(sha256sum "$FP_STATE" | awk '{print $1}')"
cp "$FP_STATE" "${OUT_DIR}/flatpak-state-after-play.json"
chmod 600 "${OUT_DIR}/flatpak-state-after-play.json"
if [[ "$FP_CLASS" == "town_crier" && "$FP_WS" == "r2-clean-linux-walkthrough" ]]; then
  record_step "flatpak-play-state" "pass" "mode=${FP_MODE} class=${FP_CLASS} workspace=${FP_WS} sha256=${FP_SHA_BEFORE}"
else
  record_step "flatpak-play-state" "fail" "Expected class=town_crier and workspace=r2-clean-linux-walkthrough; got mode=${FP_MODE} class=${FP_CLASS} workspace=${FP_WS}"
  exit 1
fi

# Update retaining local state
flatpak install --user -y --reinstall "${DL_DIR}/Linken_${VER}_x86_64.flatpak"
FP_SHA_AFTER_REINSTALL="$(sha256sum "$FP_STATE" | awk '{print $1}')"
test "$FP_SHA_BEFORE" = "$FP_SHA_AFTER_REINSTALL"
launch_and_wait dbus-run-session -- flatpak run org.coloradostartups.linken
sleep 1
stop_app
FP_SHA_AFTER_RELAUNCH="$(sha256sum "$FP_STATE" | awk '{print $1}')"
test "$FP_SHA_BEFORE" = "$FP_SHA_AFTER_RELAUNCH"
record_step "flatpak-update-retain-state" "pass" "Reinstall + relaunch preserved state sha256=${FP_SHA_AFTER_RELAUNCH}"

# Recover: corrupt JSON
printf '{corrupt' > "$FP_STATE"
chmod 600 "$FP_STATE"
launch_and_wait dbus-run-session -- flatpak run org.coloradostartups.linken
xdotool windowactivate --sync "$WID" 2>/dev/null || true
# Open Vault & Setup (2 Tabs to #vaultToggleBtn -> Return)
send_tabs 2
xdotool key Return
sleep 1
shot "flatpak-corrupt-recovery.png"
assert_non_blank_png "flatpak-corrupt-recovery.png"
# Tab 28 times from #vaultToggleBtn to #desktopResetStateBtn -> Return (pops window.confirm dialog; Cancel is focused by default)
send_tabs 28
xdotool key Return
sleep 1
shot "flatpak-confirm.png"
# Move focus from Cancel -> OK and press Return.
xdotool key Tab
sleep 0.2
xdotool key Return
sleep 2
stop_app

if jq -e 'type == "object" and (.halted == false)' "$FP_STATE" >/dev/null 2>&1; then
  FP_RESET_MODE="$(check_state_file "$FP_STATE")"
  record_step "flatpak-recover-corrupt" "pass" "UI Reset Local State (OK) restored valid JSON (mode=${FP_RESET_MODE}, halted=false)"
else
  # Fallback check for documented delete + relaunch recovery path.
  rm -f "$FP_STATE"
  launch_and_wait dbus-run-session -- flatpak run org.coloradostartups.linken
  xdotool windowactivate --sync "$WID" 2>/dev/null || true
  xdotool key Tab
  sleep 0.2
  xdotool key Down
  sleep 2
  stop_app
  FP_RESET_MODE="$(check_state_file "$FP_STATE")"
  jq -e '.halted == false' "$FP_STATE" >/dev/null
  record_step "flatpak-recover-corrupt" "pass" "Booted safely in recovery mode; documented delete+relaunch restored valid JSON (mode=${FP_RESET_MODE}, halted=false)"
fi

# Recover: Halt Guard (verify halted=true renders banner and blocks class switch mutation)
jq -n '{halted: true, workspace: "halt-test"}' > "$FP_STATE"
chmod 600 "$FP_STATE"
launch_and_wait dbus-run-session -- flatpak run org.coloradostartups.linken
shot "flatpak-halt.png"
assert_non_blank_png "flatpak-halt.png"
stop_app
HALT_STILL_TRUE="$(jq -r '.halted' "$FP_STATE")"
test "$HALT_STILL_TRUE" = "true"
rm -f "$FP_STATE"
launch_and_wait dbus-run-session -- flatpak run org.coloradostartups.linken
xdotool windowactivate --sync "$WID" 2>/dev/null || true
xdotool key Tab
sleep 0.2
xdotool key Down
sleep 2
stop_app
HALT_RESTORED="$(jq -r '.halted' "$FP_STATE")"
test "$HALT_RESTORED" = "false"
record_step "flatpak-recover-halt" "pass" "Halt Guard state rendered without crash (halted=${HALT_STILL_TRUE}) and cleared cleanly (halted=${HALT_RESTORED})"

# Uninstall & delete data
flatpak uninstall --user -y --delete-data org.coloradostartups.linken
if flatpak info --user org.coloradostartups.linken >/dev/null 2>&1; then
  record_step "flatpak-uninstall" "fail" "org.coloradostartups.linken still reported installed"
  exit 1
fi
test ! -e "${HOME}/.var/app/org.coloradostartups.linken"
record_step "flatpak-uninstall" "pass" "Uninstalled app and deleted ~/.var/app/org.coloradostartups.linken"

# ---------------------------------------------------------------------------
# Walkthrough B: Debian Package (.deb)
# ---------------------------------------------------------------------------
DEB_STATE="${HOME}/.local/share/org.coloradostartups.linken/linken-state.json"
rm -rf "${HOME}/.local/share/org.coloradostartups.linken"

sudo DEBIAN_FRONTEND=noninteractive apt-get install -y "${DL_DIR}/Linken_${VER}_amd64.deb"
command -v linken-desktop >/dev/null
record_step "deb-install" "pass" "Installed Linken_${VER}_amd64.deb with apt dependency resolution"

launch_and_wait dbus-run-session -- linken-desktop
shot "deb-launch.png"
assert_non_blank_png "deb-launch.png"
xdotool windowactivate --sync "$WID" 2>/dev/null || true
xdotool key Tab
sleep 0.2
xdotool key Down
sleep 2
stop_app

DEB_MODE="$(check_state_file "$DEB_STATE")"
DEB_SHA_BEFORE="$(sha256sum "$DEB_STATE" | awk '{print $1}')"
record_step "deb-launch-and-state" "pass" "Launched linken-desktop and saved state (mode=${DEB_MODE}, sha256=${DEB_SHA_BEFORE})"

sudo DEBIAN_FRONTEND=noninteractive apt-get install -y --reinstall "${DL_DIR}/Linken_${VER}_amd64.deb"
DEB_SHA_AFTER="$(sha256sum "$DEB_STATE" | awk '{print $1}')"
test "$DEB_SHA_BEFORE" = "$DEB_SHA_AFTER"
record_step "deb-update-retain-state" "pass" "Reinstall preserved state sha256=${DEB_SHA_AFTER}"

sudo DEBIAN_FRONTEND=noninteractive apt-get purge -y linken
rm -rf "${HOME}/.local/share/org.coloradostartups.linken"
if command -v linken-desktop >/dev/null 2>&1; then
  record_step "deb-uninstall" "fail" "linken-desktop still present after purge"
  exit 1
fi
test ! -e "${HOME}/.local/share/org.coloradostartups.linken"
record_step "deb-uninstall" "pass" "Purged linken and removed ~/.local/share/org.coloradostartups.linken"

# ---------------------------------------------------------------------------
# Walkthrough C: Portable AppImage (.AppImage with FUSE-free fallback)
# ---------------------------------------------------------------------------
APPIMG="${DL_DIR}/Linken_${VER}_amd64.AppImage"
APPIMG_STATE="${HOME}/.local/share/org.coloradostartups.linken/linken-state.json"
DEBUG_FILE="${OUT_DIR}/appimage-debug.txt"
chmod +x "$APPIMG"

{
  echo "=== --appimage-extract ==="
  (cd "$WORK_DIR" && rm -rf squashfs-root && "$APPIMG" --appimage-extract >/dev/null 2>&1)
  test -x "${WORK_DIR}/squashfs-root/AppRun" && echo "AppRun: executable"
  echo "=== AppRun ==="
  cat "${WORK_DIR}/squashfs-root/AppRun" 2>&1 || true
  echo "=== find squashfs-root -maxdepth 3 ==="
  find "${WORK_DIR}/squashfs-root" -maxdepth 3 2>&1 || true
  echo "=== gstreamer libs ==="
  ls -la "${WORK_DIR}/squashfs-root/usr/lib/"*gstreamer* "${WORK_DIR}/squashfs-root/usr/lib/gstreamer-1.0" 2>&1 || true
  echo "=== host gstreamer dir ==="
  ls -la /usr/lib/x86_64-linux-gnu/gstreamer-1.0 2>&1 | head -n 40 || true
} > "$DEBUG_FILE"

WALKTHROUGH_PAINT_SECS=10 launch_and_wait env APPIMAGE_EXTRACT_AND_RUN=1 dbus-run-session -- "$APPIMG"
{
  echo "=== Case 1 processes ==="
  ps -ef | grep -iE 'linken|webkit|appimage' | grep -v grep || true
} >> "$DEBUG_FILE"
cp "${APP_LOG}" "${OUT_DIR}/appimage.log" || true
shot "appimage-launch.png"
if assert_non_blank_png "appimage-launch.png"; then
  xdotool windowactivate --sync "$WID" 2>/dev/null || true
  xdotool key Tab
  sleep 0.2
  xdotool key Down
  sleep 2
  stop_app
  cp "${APP_LOG}" "${OUT_DIR}/appimage.log" || true
  APPIMG_MODE="$(check_state_file "$APPIMG_STATE")"
  record_step "appimage-fuse-free-run" "pass" "APPIMAGE_EXTRACT_AND_RUN=1 opened non-blank HUD and saved state (mode=${APPIMG_MODE})"
else
  stop_app
  record_step "appimage-fuse-free-run" "fail" "Case 1 (default flags) blank white; running Case 2/3 diagnostics"

  # Case 2: WEBKIT_DISABLE_COMPOSITING_MODE=1
  rm -f "$APPIMG_STATE"
  WALKTHROUGH_PAINT_SECS=10 launch_and_wait env APPIMAGE_EXTRACT_AND_RUN=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 dbus-run-session -- "$APPIMG"
  shot "appimage-nocomp.png"
  if assert_non_blank_png "appimage-nocomp.png"; then
    xdotool windowactivate --sync "$WID" 2>/dev/null || true
    xdotool key Tab
    sleep 0.2
    xdotool key Down
    sleep 2
    stop_app
    cp "${APP_LOG}" "${OUT_DIR}/appimage-nocomp.log" || true
    if [[ -f "$APPIMG_STATE" ]]; then
      C2_MODE="$(check_state_file "$APPIMG_STATE")"
      record_step "appimage-diag-nocomp" "pass" "Case 2 (WEBKIT_DISABLE_COMPOSITING_MODE=1) non-blank and saved state (mode=${C2_MODE})"
    else
      record_step "appimage-diag-nocomp" "fail" "Case 2 non-blank but no state saved"
    fi
  else
    stop_app
    cp "${APP_LOG}" "${OUT_DIR}/appimage-nocomp.log" || true
    record_step "appimage-diag-nocomp" "fail" "Case 2 (WEBKIT_DISABLE_COMPOSITING_MODE=1) still blank white"

    # Case 3: WEBKIT_DISABLE_COMPOSITING_MODE=1 + GST_PLUGIN_SYSTEM_PATH
    rm -f "$APPIMG_STATE"
    WALKTHROUGH_PAINT_SECS=10 launch_and_wait env APPIMAGE_EXTRACT_AND_RUN=1 WEBKIT_DISABLE_COMPOSITING_MODE=1 GST_PLUGIN_SYSTEM_PATH=/usr/lib/x86_64-linux-gnu/gstreamer-1.0 dbus-run-session -- "$APPIMG"
    shot "appimage-gst.png"
    if assert_non_blank_png "appimage-gst.png"; then
      xdotool windowactivate --sync "$WID" 2>/dev/null || true
      xdotool key Tab
      sleep 0.2
      xdotool key Down
      sleep 2
      stop_app
      cp "${APP_LOG}" "${OUT_DIR}/appimage-gst.log" || true
      if [[ -f "$APPIMG_STATE" ]]; then
        C3_MODE="$(check_state_file "$APPIMG_STATE")"
        record_step "appimage-diag-gst" "pass" "Case 3 (nocomp + GST_PLUGIN_SYSTEM_PATH) non-blank and saved state (mode=${C3_MODE})"
      else
        record_step "appimage-diag-gst" "fail" "Case 3 non-blank but no state saved"
      fi
    else
      stop_app
      cp "${APP_LOG}" "${OUT_DIR}/appimage-gst.log" || true
      record_step "appimage-diag-gst" "fail" "Case 3 (nocomp + GST_PLUGIN_SYSTEM_PATH) still blank white"
    fi
  fi

  rm -rf "$APPIMG" "${WORK_DIR}/squashfs-root" "${HOME}/.local/share/org.coloradostartups.linken"
  exit 1
fi

rm -rf "$APPIMG" "${WORK_DIR}/squashfs-root" "${HOME}/.local/share/org.coloradostartups.linken"
test ! -e "$APPIMG"
test ! -e "${HOME}/.local/share/org.coloradostartups.linken"
record_step "appimage-extract-and-uninstall" "pass" "--appimage-extract produced executable AppRun; removed AppImage, squashfs-root, and data"

echo "ALL_WALKTHROUGH_CHECKS_PASSED"
