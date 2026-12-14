// SPDX-License-Identifier: Apache-2.0
(function () {
  const invoke = window.__TAURI__?.core?.invoke;
  const approveBtn = document.getElementById("approveBtn");
  const denyBtn = document.getElementById("denyBtn");
  const digestPill = document.getElementById("digestPill");
  const payloadBox = document.getElementById("payloadBox");
  const errorEl = document.getElementById("approveError");
  let currentDigest = "";
  let submitting = false;

  function setButtonsDisabled(disabled) {
    if (approveBtn) approveBtn.disabled = disabled || !currentDigest;
    if (denyBtn) denyBtn.disabled = disabled;
  }

  async function loadPrompt() {
    if (approveBtn) approveBtn.disabled = true;
    if (!invoke) {
      if (digestPill) digestPill.textContent = "Unavailable";
      if (payloadBox) payloadBox.textContent = "Tauri IPC bridge unavailable.";
      return;
    }
    try {
      const view = await invoke("approve_ready");
      currentDigest = typeof view?.digest === "string" ? view.digest : "";
      if (!currentDigest) {
        throw new Error("Missing approval digest");
      }
      if (digestPill) digestPill.textContent = `SHA-256: ${currentDigest.slice(0, 16)}...`;
      if (payloadBox) payloadBox.textContent = typeof view?.payload === "string" ? view.payload : "";
      if (approveBtn) approveBtn.disabled = false;
    } catch (err) {
      if (digestPill) digestPill.textContent = "Error";
      if (errorEl) errorEl.textContent = String(err);
    }
  }

  async function answer(approved) {
    if (!invoke || submitting) return;
    submitting = true;
    setButtonsDisabled(true);
    try {
      await invoke("approve_answer", { approved, digest: currentDigest });
    } catch (err) {
      submitting = false;
      setButtonsDisabled(false);
      if (errorEl) errorEl.textContent = String(err);
    }
  }

  if (approveBtn) approveBtn.addEventListener("click", () => void answer(true));
  if (denyBtn) denyBtn.addEventListener("click", () => void answer(false));
  void loadPrompt();
})();
