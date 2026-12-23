// SPDX-License-Identifier: Apache-2.0
(function () {
  const invoke = window.__TAURI__?.core?.invoke;
  const KEYS = ["linkedin-token", "app-secret"];
  const $ = (id) => document.getElementById(id);

  function setStatus(msg) {
    const el = $("statusLine");
    if (el) el.textContent = msg;
  }

  function showOutput(id, value) {
    const el = $(id);
    if (!el) return;
    el.classList.remove("hidden");
    el.textContent = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }

  async function refreshSecrets() {
    if (!invoke) {
      $("keyringSummary").textContent = "Tauri IPC unavailable";
      return;
    }
    const grid = $("secretGrid");
    grid.replaceChildren();
    let present = 0;
    for (const key of KEYS) {
      let has = false;
      try {
        has = await invoke("secret_has", { key });
      } catch (err) {
        setStatus(String(err));
      }
      if (has) present += 1;
      const chip = document.createElement("span");
      chip.className = "pill";
      chip.textContent = `${key}: ${has ? "stored" : "unset"}`;
      grid.appendChild(chip);
    }
    $("keyringSummary").textContent = `${present}/${KEYS.length} stored`;
  }

  async function refreshConnections() {
    if (!invoke) {
      $("cfStatus").textContent = "Tauri IPC unavailable";
      $("ghStatus").textContent = "Tauri IPC unavailable";
      return;
    }
    try {
      const cfConnected = await invoke("cf_status");
      $("cfStatus").textContent = cfConnected ? "Connected" : "Not connected";
    } catch (err) {
      $("cfStatus").textContent = "Status error";
      setStatus(String(err));
    }
    try {
      const ghSignedIn = await invoke("gh_status");
      $("ghStatus").textContent = ghSignedIn ? "Signed in" : "Signed out";
    } catch (err) {
      $("ghStatus").textContent = "Status error";
      setStatus(String(err));
    }
  }

  $("secretSaveBtn").addEventListener("click", async () => {
    const key = $("secretKey").value;
    const value = $("secretVal").value;
    try {
      await invoke("secret_set", { key, value });
      $("secretVal").value = "";
      setStatus(`Saved ${key} to OS keyring`);
      await refreshSecrets();
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("secretDeleteBtn").addEventListener("click", async () => {
    const key = $("secretKey").value;
    try {
      await invoke("secret_delete", { key });
      setStatus(`Deleted ${key} from OS keyring`);
      await refreshSecrets();
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("secretClearBtn").addEventListener("click", async () => {
    try {
      await invoke("secret_clear_all");
      setStatus("Cleared allowlisted OS keyring secrets");
      await refreshSecrets();
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("cfConnectBtn").addEventListener("click", async () => {
    const clientId = $("cfClientId").value.trim();
    try {
      await invoke("cf_connect", { clientId });
      $("cfStatus").textContent = "Connected";
      setStatus("Cloudflare OAuth connected");
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("cfAccountsBtn").addEventListener("click", async () => {
    try {
      const accounts = await invoke("cf_accounts");
      showOutput("cfOutput", accounts);
      $("cfStatus").textContent = `${accounts.length} account(s)`;
      if (accounts.length === 1 && !$("cfAccountId").value.trim()) {
        $("cfAccountId").value = accounts[0].id || "";
      }
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("cfDeployBtn").addEventListener("click", async () => {
    const accountId = $("cfAccountId").value.trim() || null;
    const scriptName = $("cfScriptName").value.trim();
    const d1Name = $("cfD1Name").value.trim() || null;
    const secretKeys = $("cfAttachAppSecret").checked ? ["app-secret"] : [];
    const btn = $("cfDeployBtn");
    btn.disabled = true;
    try {
      setStatus("Waiting for deploy approval...");
      const result = await invoke("cf_deploy", {
        req: {
          accountId,
          subdomain: null,
          scriptName,
          d1Name,
          secretKeys,
          addingCrons: 0,
        },
      });
      showOutput("cfOutput", result);
      $("cfStatus").textContent = "Deployed";
      if (result && result.workerUrl && !$("stateNote").value.trim()) {
        $("stateNote").value = result.workerUrl;
      }
      setStatus(`Deployed ${result.scriptName} to ${result.workerUrl}`);
    } catch (err) {
      setStatus(String(err));
    } finally {
      btn.disabled = false;
    }
  });

  $("cfDisconnectBtn").addEventListener("click", async () => {
    const clientId = $("cfClientId").value.trim() || null;
    try {
      await invoke("cf_disconnect", { clientId });
      $("cfStatus").textContent = "Not connected";
      $("cfOutput").classList.add("hidden");
      setStatus("Disconnected Cloudflare");
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghStartBtn").addEventListener("click", async () => {
    const clientId = $("ghClientId").value.trim();
    try {
      const prompt = await invoke("gh_device_start", { clientId });
      showOutput("ghPrompt", `Open ${prompt.verificationUri} and enter code: ${prompt.userCode}`);
      $("ghStatus").textContent = "Awaiting authorization";
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghPollBtn").addEventListener("click", async () => {
    const clientId = $("ghClientId").value.trim();
    try {
      const res = await invoke("gh_device_poll", { clientId });
      $("ghStatus").textContent = typeof res === "string" ? res : res?.status || "Updated";
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghOrgsBtn").addEventListener("click", async () => {
    try {
      const orgs = await invoke("gh_orgs");
      showOutput("ghPrompt", orgs);
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("ghCreateRepoBtn").addEventListener("click", async () => {
    const owner = $("ghOwner").value.trim() || null;
    const name = $("ghRepoName").value.trim();
    const btn = $("ghCreateRepoBtn");
    btn.disabled = true;
    try {
      setStatus("Waiting for private repo approval...");
      const res = await invoke("gh_create_repo", {
        req: {
          owner,
          name,
          description: "Linken private workspace vault",
          branch: null,
          commitMessage: null,
          files: [],
          enableActionsPr: false,
        },
      });
      showOutput("ghPrompt", res);
      setStatus(`Private repository ready: ${res.repo?.full_name || name}`);
    } catch (err) {
      setStatus(String(err));
    } finally {
      btn.disabled = false;
    }
  });

  $("ghDisconnectBtn").addEventListener("click", async () => {
    try {
      await invoke("gh_disconnect");
      $("ghStatus").textContent = "Signed out";
      $("ghPrompt").classList.add("hidden");
      setStatus("Signed out of GitHub");
    } catch (err) {
      setStatus(String(err));
    }
  });

  async function buildMergedStateObject() {
    let existing = {};
    try {
      const raw = await invoke("state_load");
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          existing = parsed;
        }
      }
    } catch {
      existing = {};
    }
    return { ...existing, workspace: $("stateNote").value.trim() };
  }

  $("saveStateBtn").addEventListener("click", async () => {
    try {
      const bridge = window.__LINKEN_DESKTOP_STATE__;
      if (bridge?.saveWorkspace) {
        await bridge.saveWorkspace($("stateNote").value.trim());
      } else {
        const payload = JSON.stringify(await buildMergedStateObject());
        await invoke("state_save", { stateJson: payload });
      }
      setStatus("Saved local state");
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("loadStateBtn").addEventListener("click", async () => {
    try {
      const bridge = window.__LINKEN_DESKTOP_STATE__;
      if (bridge?.reload) {
        const note = await bridge.reload();
        $("stateNote").value = note || "";
        setStatus("Loaded local state");
        return;
      }
      const raw = await invoke("state_load");
      if (raw) {
        const parsed = JSON.parse(raw);
        $("stateNote").value = parsed.workspace || "";
        setStatus("Loaded local state");
      } else {
        setStatus("No saved state yet");
      }
    } catch (err) {
      setStatus(String(err));
    }
  });

  $("exportStateBtn").addEventListener("click", async () => {
    try {
      const bridge = window.__LINKEN_DESKTOP_STATE__;
      const obj = bridge?.getSnapshot ? await bridge.getSnapshot() : await buildMergedStateObject();
      const payload = JSON.stringify(obj, null, 2);
      const bytes = Array.from(new TextEncoder().encode(payload));
      const savedPath = await invoke("save_download", { name: "linken-state.json", bytes });
      setStatus(`Exported to ${savedPath}`);
    } catch (err) {
      setStatus(String(err));
    }
  });

  void refreshSecrets();
  void refreshConnections();
})();
