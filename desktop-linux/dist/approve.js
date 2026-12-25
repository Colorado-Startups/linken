// SPDX-License-Identifier: Apache-2.0
// Isolated approval modal controller: verifies payload SHA-256 client-side, delays arming
// Approve by ARM_MS, keeps focus on Cancel, and binds Escape to cancel.

export const ARM_MS = 400;

const DIGEST_HEX = /^[0-9a-f]{64}$/i;

export async function sha256Hex(text, subtle = globalThis.crypto?.subtle) {
  if (typeof text !== "string") {
    throw new Error("Approval payload must be text");
  }
  if (!subtle || typeof subtle.digest !== "function") {
    throw new Error("Web Crypto SHA-256 unavailable");
  }
  const bytes = new TextEncoder().encode(text);
  const hash = await subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function initApprove({
  invoke,
  doc = globalThis.document,
  subtle = globalThis.crypto?.subtle,
  armMs = ARM_MS,
  setTimer = globalThis.setTimeout,
  clearTimer = globalThis.clearTimeout,
} = {}) {
  const approveBtn = doc?.getElementById("approveBtn");
  const denyBtn = doc?.getElementById("denyBtn");
  const digestPill = doc?.getElementById("digestPill");
  const payloadBox = doc?.getElementById("payloadBox");
  const errorEl = doc?.getElementById("approveError");
  let currentDigest = "";
  let verified = false;
  let armed = false;
  let cancelled = false;
  let submitting = false;
  let armTimer = null;

  function clearArmTimer() {
    if (armTimer !== null) {
      clearTimer(armTimer);
      armTimer = null;
    }
  }

  function focusCancel() {
    denyBtn?.focus?.();
  }

  function setButtonsDisabled(disabled) {
    if (approveBtn) approveBtn.disabled = disabled || cancelled || !verified || !armed || !currentDigest;
    if (denyBtn) denyBtn.disabled = disabled;
  }

  function failClosed(pillText, message) {
    clearArmTimer();
    currentDigest = "";
    verified = false;
    armed = false;
    if (approveBtn) approveBtn.disabled = true;
    if (denyBtn) denyBtn.disabled = false;
    if (digestPill) digestPill.textContent = pillText;
    if (errorEl) errorEl.textContent = message;
    focusCancel();
  }

  async function loadPrompt() {
    if (approveBtn) approveBtn.disabled = true;
    focusCancel();
    if (!invoke) {
      if (digestPill) digestPill.textContent = "Unavailable";
      if (payloadBox) payloadBox.textContent = "Tauri IPC bridge unavailable.";
      return;
    }
    try {
      const view = await invoke("approve_ready");
      if (cancelled) return;
      const payload = typeof view?.payload === "string" ? view.payload : null;
      const digest = typeof view?.digest === "string" ? view.digest.trim() : "";
      if (payloadBox) payloadBox.textContent = payload ?? "";
      if (payload === null || !DIGEST_HEX.test(digest)) {
        failClosed(
          "Digest mismatch",
          "Approval payload digest verification failed; approval blocked. Click Cancel.",
        );
        return;
      }
      let computed = "";
      try {
        computed = await sha256Hex(payload, subtle);
      } catch {
        if (cancelled) return;
        failClosed(
          "Digest mismatch",
          "Approval payload digest verification failed; approval blocked. Click Cancel.",
        );
        return;
      }
      if (cancelled) return;
      if (computed !== digest.toLowerCase()) {
        failClosed(
          "Digest mismatch",
          "Approval payload digest verification failed; approval blocked. Click Cancel.",
        );
        return;
      }
      currentDigest = digest.toLowerCase();
      verified = true;
      armed = false;
      if (digestPill) digestPill.textContent = `SHA-256: ${currentDigest.slice(0, 16)}...`;
      if (approveBtn) approveBtn.disabled = true;
      focusCancel();
      clearArmTimer();
      armTimer = setTimer(() => {
        armTimer = null;
        if (cancelled || submitting || !verified || !currentDigest) return;
        armed = true;
        if (approveBtn) approveBtn.disabled = false;
        focusCancel();
      }, armMs);
    } catch (err) {
      failClosed("Error", String(err));
    }
  }

  async function answer(approved) {
    const nextApproved = approved === true;
    if (!invoke || submitting) return;
    if (nextApproved && (cancelled || !verified || !armed || !currentDigest)) return;
    if (!nextApproved) cancelled = true;
    submitting = true;
    clearArmTimer();
    setButtonsDisabled(true);
    try {
      await invoke("approve_answer", { approved: nextApproved, digest: currentDigest });
    } catch (err) {
      submitting = false;
      setButtonsDisabled(false);
      if (errorEl) errorEl.textContent = String(err);
      focusCancel();
    }
  }

  if (approveBtn) approveBtn.addEventListener("click", () => void answer(true));
  if (denyBtn) denyBtn.addEventListener("click", () => void answer(false));
  if (doc) {
    doc.addEventListener("keydown", (event) => {
      if (event?.key === "Escape") {
        event.preventDefault?.();
        void answer(false);
      }
    });
  }

  return { ready: loadPrompt(), answer };
}

if (typeof window !== "undefined" && typeof document !== "undefined" && document.getElementById("approveBtn")) {
  initApprove({ invoke: window.__TAURI__?.core?.invoke });
}
