// SPDX-License-Identifier: Apache-2.0
// Isolated approval modal controller for desktop-linux approve-* windows.
const tauriCore = globalThis.__TAURI__?.core;

window.addEventListener('DOMContentLoaded', async () => {
  const payloadEl = document.getElementById('approvePayload');
  const digestEl = document.getElementById('approveDigestBadge');
  const confirmBtn = document.getElementById('approveConfirmBtn');
  const cancelBtn = document.getElementById('approveCancelBtn');
  if (confirmBtn) confirmBtn.disabled = true;

  let digest = '';
  if (cancelBtn) {
    cancelBtn.addEventListener('click', () => {
      if (tauriCore) void tauriCore.invoke('approve_answer', { approved: false, digest });
    });
  }

  if (!tauriCore) {
    if (payloadEl) payloadEl.textContent = 'Desktop IPC bridge unavailable.';
    return;
  }

  try {
    const view = await tauriCore.invoke('approve_ready');
    digest = typeof view?.digest === 'string' ? view.digest : '';
    if (payloadEl) payloadEl.textContent = typeof view?.payload === 'string' ? view.payload : '';
    if (digestEl) digestEl.textContent = digest ? `SHA-256 ${digest.slice(0, 12)}` : 'No digest';
    if (confirmBtn && digest) {
      confirmBtn.disabled = false;
      confirmBtn.addEventListener('click', () => {
        void tauriCore.invoke('approve_answer', { approved: true, digest });
      });
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (payloadEl) payloadEl.textContent = `Could not load approval summary: ${msg}`;
    if (digestEl) digestEl.textContent = 'Error';
  }
});
