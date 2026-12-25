// SPDX-License-Identifier: Apache-2.0
//! Linken Linux Desktop: free open-source Apache-2.0 Tauri 2 shell delegating OAuth/PKCE,
//! Cloudflare, GitHub, Keyring `AllowlistStore`, atomic file saves, and `ApprovalGate`
//! onto `character-kit-core`.

use std::{
    collections::{HashMap, HashSet},
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use character_kit_core::{
    approval::{ApprovalGate, ApprovalView},
    bundle::Bundle,
    cloudflare, files,
    github::{self, PollStatus, PublicDevicePrompt},
    net::{self, AuditFetchResult, HostAllowlist, HttpBridgeRequest, HttpBridgeResponse},
    oauth::{self, Flow, Provider, SignInSlot, Token},
    secrets::{AllowlistStore, SecretError, SecretStore},
    state::StateStore,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
    menu::{Menu, MenuItem},
    tray::TrayIconBuilder,
};
use tauri_plugin_dialog::{Dialog, DialogExt};
use tauri_plugin_opener::{Opener, OpenerExt};

const SERVICE_ID: &str = "org.coloradostartups.linken";
const APP_NAME: &str = "Linken";
const USER_AGENT: &str = "linken-desktop/1.5.2";
const STATE_FILENAME: &str = "linken-state.json";
const APPROVAL_PATH: &str = "approve.html";
const CF_TOKEN_KEY: &str = "__character_kit_cf_token";
const GH_TOKEN_KEY: &str = "__character_kit_gh_token";
const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const OAUTH_WAIT_TIMEOUT: Duration = Duration::from_secs(300);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);
const HEALTH_WAIT_TRIES: u32 = 30;
const HEALTH_WAIT_GAP: Duration = Duration::from_secs(4);

const WRITABLE_SECRETS: [&str; 2] = ["linkedin-token", "app-secret"];
const READABLE_SECRETS: [&str; 0] = [];
/// Key prefix reserved for native provider token persistence inside OS keychain storage.
pub const RESERVED_SECRET_PREFIX: &str = "__character_kit_";
const ALLOWED_SAVE_EXTS: [&str; 5] = ["zip", "json", "png", "pdf", "csv"];
const ALLOWED_HTTP_HOSTS: [&str; 1] = ["api.linkedin.com"];

/// Expected `manifest_sha256` of the compile-time pinned Linken edge Worker [`Bundle`].
pub const PINNED_WORKER_MANIFEST_SHA256: &str =
    "48def5a9662ba1643419f8a2a2de11c26a1f8d8535ec3614d253d379cd1aca35";

/// Compile-time pinned Worker [`Bundle`] JSON deployed by `cf_deploy`.
///
/// Worker code is never accepted from webview IPC; `ShellConfig::validate` and `cf_deploy`
/// verify every module SHA-256 and `manifest_sha256` with `Bundle::from_json` before deploy.
pub const PINNED_WORKER_BUNDLE_JSON: &str = r#"{"main_module":"index.mjs","modules":[{"name":"index.mjs","content_type":"application/javascript+module","content_base64":"Ly8gU1BEWC1MaWNlbnNlLUlkZW50aWZpZXI6IEFwYWNoZS0yLjAKZXhwb3J0IGRlZmF1bHQgewogIGFzeW5jIGZldGNoKHJlcXVlc3QpIHsKICAgIGNvbnN0IHVybCA9IG5ldyBVUkwocmVxdWVzdC51cmwpOwogICAgaWYgKHVybC5wYXRobmFtZSA9PT0gIi9hcGkvaGVhbHRoIikgewogICAgICByZXR1cm4gUmVzcG9uc2UuanNvbih7IG9rOiB0cnVlLCBzZXJ2aWNlOiAibGlua2VuLWVkZ2UiIH0pOwogICAgfQogICAgcmV0dXJuIG5ldyBSZXNwb25zZSgiTm90IEZvdW5kIiwgeyBzdGF0dXM6IDQwNCB9KTsKICB9LAp9Owo=","sha256":"da2792eeb38d4a6ecbc899dbe7765687473bfec6dd5fbda0b5924b29ecaba1a7"}],"metadata":{"compatibility_date":"2026-12-01"},"migrations":[],"manifest_sha256":"48def5a9662ba1643419f8a2a2de11c26a1f8d8535ec3614d253d379cd1aca35"}"#;

/// OS credential manager adapter backed by `keyring` (`Secret Service` on Linux).
#[derive(Debug, Default)]
pub struct KeyringStore;

impl SecretStore for KeyringStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.get(service, key).map(|found| found.is_some())
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        entry
            .set_password(value)
            .map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }
}

/// Shared trait-object adapter enabling `AllowlistStore` over either `KeyringStore` or test `MemoryStore`.
#[derive(Clone)]
pub struct SharedStore(pub Arc<dyn SecretStore>);

impl SecretStore for SharedStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        self.0.get(service, key)
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.0.has(service, key)
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        self.0.set(service, key, value)
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        self.0.delete(service, key)
    }
}

#[derive(Serialize, Deserialize)]
struct StoredToken {
    secret: String,
    refresh_secret: Option<String>,
    expires_at_unix: u64,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

/// Runtime settings for the Linken desktop shell.
#[derive(Debug, Clone)]
pub struct ShellConfig {
    pub app_name: String,
    pub service_id: String,
    pub writable_secrets: Vec<String>,
    pub readable_secrets: Vec<String>,
    pub allowed_save_extensions: Vec<String>,
    pub allowed_http_hosts: Vec<String>,
    pub oauth_providers: HashMap<String, Provider>,
    pub bundle_json: Option<String>,
    pub state_filename: String,
    pub approval_path: String,
    pub user_agent: String,
}

impl Default for ShellConfig {
    fn default() -> Self {
        Self {
            app_name: String::from(APP_NAME),
            service_id: String::from(SERVICE_ID),
            writable_secrets: WRITABLE_SECRETS.iter().map(|s| (*s).to_owned()).collect(),
            readable_secrets: READABLE_SECRETS.iter().map(|s| (*s).to_owned()).collect(),
            allowed_save_extensions: ALLOWED_SAVE_EXTS.iter().map(|s| (*s).to_owned()).collect(),
            allowed_http_hosts: ALLOWED_HTTP_HOSTS.iter().map(|s| (*s).to_owned()).collect(),
            oauth_providers: HashMap::new(),
            bundle_json: Some(String::from(PINNED_WORKER_BUNDLE_JSON)),
            state_filename: String::from(STATE_FILENAME),
            approval_path: String::from(APPROVAL_PATH),
            user_agent: String::from(USER_AGENT),
        }
    }
}

impl ShellConfig {
    /// Validates identifiers, reserved key prefixes, secret subset invariants, paths, OAuth providers, and Worker bundle.
    pub fn validate(&self) -> Result<(), String> {
        if self.app_name.trim().is_empty() {
            return Err(String::from("ShellConfig.app_name cannot be empty"));
        }
        if self.service_id.trim().is_empty() {
            return Err(String::from("ShellConfig.service_id cannot be empty"));
        }
        if self.user_agent.trim().is_empty() {
            return Err(String::from("ShellConfig.user_agent cannot be empty"));
        }
        for key in self
            .writable_secrets
            .iter()
            .chain(self.readable_secrets.iter())
        {
            let trimmed = key.trim();
            if trimmed.is_empty() {
                return Err(String::from("Secret key cannot be empty"));
            }
            if trimmed.starts_with(RESERVED_SECRET_PREFIX) {
                return Err(format!(
                    "Secret key prefix {RESERVED_SECRET_PREFIX} is reserved for native sessions"
                ));
            }
        }
        for key in &self.readable_secrets {
            if !self.writable_secrets.contains(key) {
                return Err(format!("Readable secret {key} must be in writable_secrets"));
            }
        }
        let clean_approval = self.approval_path.trim();
        let rel = files::validate_relative_path(clean_approval).map_err(|e| e.to_string())?;
        if rel.extension().and_then(|e| e.to_str()) != Some("html") {
            return Err(String::from(
                "ShellConfig.approval_path must end with .html",
            ));
        }
        files::validate_save_name(&self.state_filename, &["json"]).map_err(|e| e.to_string())?;
        if let Some(raw) = self.bundle_json.as_deref() {
            Bundle::from_json(raw).map_err(|e| format!("Invalid bundled Worker artifact: {e}"))?;
        }
        for (provider_id, provider) in &self.oauth_providers {
            validate_nonempty_id(provider_id, "OAuth provider ID")?;
            validate_oauth_client_id(&provider.client_id)?;
            if provider.name.trim().is_empty() {
                return Err(String::from("OAuth provider name cannot be empty"));
            }
            net::validate_public_https_url(&provider.authorize_url).map_err(|e| e.to_string())?;
            net::validate_public_https_url(&provider.token_url).map_err(|e| e.to_string())?;
            if let Some(revoke) = provider
                .revoke_url
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                net::validate_public_https_url(revoke).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }
}

#[derive(Default)]
struct PendingOAuth {
    slot: SignInSlot,
    generation: u64,
    flow: Option<Flow>,
    cancel_rx: Option<tokio::sync::oneshot::Receiver<()>>,
}

/// Managed desktop state isolating native OAuth tokens, keychain allowlists, and approval prompts.
pub struct LinkenDesktopState {
    pub config: ShellConfig,
    pub secrets: AllowlistStore<SharedStore>,
    provider_store: SharedStore,
    pub readable_secrets: HashSet<String>,
    pub cf_slot: SignInSlot,
    pub cf_token: Mutex<Option<Token>>,
    pub gh_auth: github::GitHubAuth,
    gh_store_lock: Mutex<()>,
    oauth_pending: Mutex<HashMap<String, PendingOAuth>>,
    oauth_tokens: Mutex<HashMap<String, Token>>,
    pub approval: ApprovalGate,
    pub http_allowlist: HostAllowlist,
    pub http: reqwest::Client,
}

impl LinkenDesktopState {
    /// Creates managed desktop state backed by the OS keychain (`KeyringStore`).
    pub fn new(config: ShellConfig) -> Result<Self, String> {
        Self::with_shared_store(config, Arc::new(KeyringStore))
    }

    /// Creates managed desktop state backed by an injected `SecretStore` (for unit tests).
    pub fn with_shared_store(
        config: ShellConfig,
        store: Arc<dyn SecretStore>,
    ) -> Result<Self, String> {
        config.validate()?;
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;
        let shared = SharedStore(store);
        let secrets = AllowlistStore::new(shared.clone(), &config.writable_secrets);
        let readable_secrets = config.readable_secrets.iter().cloned().collect();
        let http_allowlist = HostAllowlist::new(&config.allowed_http_hosts);
        let state = Self {
            config,
            secrets,
            provider_store: shared,
            readable_secrets,
            cf_slot: SignInSlot::new(),
            cf_token: Mutex::new(None),
            gh_auth: github::GitHubAuth::new(),
            gh_store_lock: Mutex::new(()),
            oauth_pending: Mutex::new(HashMap::new()),
            oauth_tokens: Mutex::new(HashMap::new()),
            approval: ApprovalGate::new(),
            http_allowlist,
            http,
        };
        if let Some(cf) = state.load_persisted_token(CF_TOKEN_KEY) {
            *state.cf_token.lock().unwrap_or_else(|e| e.into_inner()) = Some(cf);
        }
        if let Some(gh) = state.load_persisted_token(GH_TOKEN_KEY) {
            state.gh_auth.restore_token(gh);
        }
        Ok(state)
    }

    fn load_persisted_token(&self, key: &str) -> Option<Token> {
        let raw = self
            .provider_store
            .get(&self.config.service_id, key)
            .ok()
            .flatten()?;
        let Ok(stored) = serde_json::from_str::<StoredToken>(&raw) else {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return None;
        };
        let remaining = stored.expires_at_unix.saturating_sub(now_unix_secs());
        if remaining == 0 {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return None;
        }
        Some(Token::from_remaining(
            stored.secret,
            stored.refresh_secret,
            remaining,
        ))
    }

    fn persist_token_fields(
        &self,
        key: &str,
        secret: &str,
        refresh: Option<&str>,
        remaining_secs: u64,
    ) {
        if remaining_secs == 0 {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return;
        }
        let entry = StoredToken {
            secret: secret.to_owned(),
            refresh_secret: refresh.map(ToOwned::to_owned),
            expires_at_unix: now_unix_secs().saturating_add(remaining_secs),
        };
        if let Ok(json) = serde_json::to_string(&entry) {
            let _ = self.provider_store.set(&self.config.service_id, key, &json);
        }
    }

    /// Persists the active Cloudflare OAuth token in native-only storage.
    pub fn persist_cf_token(&self, token: &Token) {
        let Some(bearer) = token.bearer() else {
            let _ = self.clear_cf_token();
            return;
        };
        self.persist_token_fields(
            CF_TOKEN_KEY,
            bearer,
            token.refresh_token(),
            token.remaining_secs(),
        );
    }

    /// Removes any persisted Cloudflare OAuth token from native-only storage.
    pub fn clear_cf_token(&self) -> Result<(), String> {
        self.provider_store
            .delete(&self.config.service_id, CF_TOKEN_KEY)
            .map_err(|e| e.to_string())
    }

    /// Persists the active GitHub App token in native-only storage.
    pub fn persist_gh_token(&self) {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((secret, refresh, remaining)) = self.gh_auth.export_token_snapshot() {
            self.persist_token_fields(GH_TOKEN_KEY, &secret, refresh.as_deref(), remaining);
        }
    }

    /// Clears the in-memory and persisted GitHub App session.
    pub fn disconnect_gh(&self) -> Result<(), String> {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.gh_auth.disconnect();
        self.provider_store
            .delete(&self.config.service_id, GH_TOKEN_KEY)
            .map_err(|e| e.to_string())
    }

    /// Returns the active Cloudflare bearer token from native memory.
    pub fn cf_bearer(&self) -> Result<String, String> {
        let guard = self.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        let Some(token) = guard.as_ref() else {
            return Err(String::from("Connect Cloudflare first"));
        };
        token
            .bearer()
            .map(ToOwned::to_owned)
            .ok_or_else(|| String::from("Cloudflare session expired; reconnect Cloudflare first"))
    }

    /// Returns the active GitHub App bearer token from native memory.
    pub fn gh_bearer(&self) -> Result<String, String> {
        self.gh_auth.bearer().map_err(|e| e.to_string())
    }

    /// Reads an allowlisted secret only if explicitly marked readable (`READABLE_SECRETS` is empty by default).
    pub fn read_readable_secret(&self, key: &str) -> Result<Option<String>, String> {
        if !self.readable_secrets.contains(key) {
            return Err(format!("{key} is not in the readable secrets subset"));
        }
        self.secrets
            .get(&self.config.service_id, key)
            .map_err(|e| e.to_string())
    }

    /// Cancels and clears any pending loopback OAuth attempt for `provider_id`.
    pub fn cancel_pending_oauth(&self, provider_id: &str) {
        let mut map = self.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(provider_id) {
            entry.slot.cancel();
            entry.flow = None;
            entry.cancel_rx = None;
        }
    }

    /// Starts a loopback OAuth flow restricted strictly to `config.oauth_providers` and cancels the slot on error.
    pub async fn begin_oauth_loopback_with_opener<F>(
        &self,
        provider_id: &str,
        open_url: F,
    ) -> Result<String, String>
    where
        F: FnOnce(&str) -> Result<(), String>,
    {
        let clean_id = validate_nonempty_id(provider_id, "OAuth provider ID")?;
        let provider = self
            .config
            .oauth_providers
            .get(clean_id)
            .cloned()
            .ok_or_else(|| format!("Unknown OAuth provider: {clean_id}"))?;

        let slot = {
            let mut map = self.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
            let entry = map.entry(clean_id.to_owned()).or_default();
            let (generation, cancel_rx) = entry.slot.begin();
            entry.generation = generation;
            entry.flow = None;
            entry.cancel_rx = Some(cancel_rx);
            generation
        };

        let flow = match Flow::begin(provider, &self.config.app_name).await {
            Ok(flow) => flow,
            Err(err) => {
                self.cancel_pending_oauth(clean_id);
                return Err(connect_err_msg(err));
            }
        };
        let auth_url = flow.url.clone();
        if let Err(err) = open_url(&auth_url) {
            self.cancel_pending_oauth(clean_id);
            return Err(err);
        }

        let mut map = self.oauth_pending.lock().unwrap_or_else(|e| e.into_inner());
        let Some(entry) = map.get_mut(clean_id) else {
            return Err(String::from("OAuth session missing"));
        };
        if !entry.slot.is_current(slot) {
            return Err(String::from("OAuth sign-in was superseded"));
        }
        entry.flow = Some(flow);
        Ok(auth_url)
    }

    /// Cancels pending sign-in, removes any stored token, and revokes it against the configured provider.
    pub async fn disconnect_oauth(&self, provider_id: &str) -> Result<bool, String> {
        let clean_id = validate_nonempty_id(provider_id, "OAuth provider ID")?;
        self.cancel_pending_oauth(clean_id);
        let removed = self
            .oauth_tokens
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .remove(clean_id);
        if let (Some(tok), Some(provider)) = (
            removed.as_ref(),
            self.config.oauth_providers.get(clean_id).cloned(),
        ) && let Some(bearer) = tok.bearer()
        {
            let _ = oauth::revoke(&self.http, &provider, bearer).await;
        }
        Ok(removed.is_some())
    }

    fn resolve_cf_secret_bindings(
        &self,
        secret_keys: &[String],
    ) -> Result<Vec<(String, String)>, String> {
        let mut pairs = Vec::with_capacity(secret_keys.len());
        for key in secret_keys {
            let cf_name = key.trim().replace('-', "_").to_ascii_uppercase();
            cloudflare::validate_secret_name(&cf_name).map_err(|e| e.to_string())?;
            let val = self
                .secrets
                .get(&self.config.service_id, key)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Secret {key} is not set yet"))?;
            pairs.push((cf_name, val));
        }
        Ok(pairs)
    }

    async fn prepare_cf_smoke_deploy(
        &self,
        api: &cloudflare::Api<'_>,
        req: &CfDeployRequest,
    ) -> Result<PreparedCfDeploy, String> {
        let bundle_raw = self
            .config
            .bundle_json
            .as_deref()
            .ok_or_else(|| String::from("No pinned Worker bundle configured for this app"))?;
        let bundle = Bundle::from_json(bundle_raw).map_err(|e| e.to_string())?;
        let clean_script =
            cloudflare::validate_script_name(&req.script_name).map_err(|e| e.to_string())?;
        let secret_pairs = self.resolve_cf_secret_bindings(&req.secret_keys)?;

        let acct = match req
            .account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(id) => cloudflare::validate_account_id(id)
                .map_err(|e| e.to_string())?
                .to_owned(),
            None => api
                .account_for_subdomain(req.subdomain.as_deref())
                .await
                .map_err(|e| e.to_string())?,
        };
        let clean_d1_name = req
            .d1_name
            .as_deref()
            .map(cloudflare::validate_d1_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        bundle
            .form_with_d1_binding(
                clean_d1_name
                    .as_ref()
                    .map(|_| "00000000-0000-4000-8000-000000000000"),
            )
            .map_err(|e| e.to_string())?;

        // Preflight the workers.dev subdomain before approval or any remote writes so
        // missing subdomain setup cannot strand an orphan Worker on the account.
        let workers_subdomain = api
            .workers_subdomain(&acct)
            .await
            .map_err(|e| e.to_string())?;

        let exists = api
            .script_exists(&acct, &clean_script)
            .await
            .map_err(|e| e.to_string())?;
        if exists {
            return Err(format!(
                "Worker {clean_script} already exists on account {acct}; the pinned health-smoke bundle will not overwrite an existing Worker. Choose a fresh script name."
            ));
        }

        let existing_d1 = match clean_d1_name.as_deref() {
            Some(name) => api.find_d1(&acct, name).await.map_err(|e| e.to_string())?,
            None => None,
        };
        let adding_d1 = clean_d1_name.is_some() && existing_d1.is_none();
        let limits = api
            .check_free_plan_limits(&acct, true, adding_d1, req.adding_crons)
            .await
            .map_err(|e| e.to_string())?;

        let secret_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
        let summary = json!({
            "action": "cf_deploy",
            "bundleKind": "health-smoke",
            "healthEndpoint": "/api/health",
            "accountId": acct,
            "workersSubdomain": workers_subdomain,
            "scriptName": clean_script,
            "manifestSha256": bundle.manifest_sha256,
            "replacesExistingWorker": false,
            "d1DatabaseName": clean_d1_name,
            "d1BindingName": clean_d1_name.as_ref().map(|_| bundle.d1_binding_name()),
            "reusesExistingD1": existing_d1.is_some(),
            "migrationCount": bundle.migrations.len(),
            "secretNames": secret_names,
            "warnings": limits.warnings,
        });

        Ok(PreparedCfDeploy {
            bundle,
            account_id: acct,
            script_name: clean_script,
            d1_name: clean_d1_name,
            secret_pairs,
            summary,
        })
    }

    async fn execute_cf_smoke_deploy(
        &self,
        api: &cloudflare::Api<'_>,
        prepared: &PreparedCfDeploy,
    ) -> Result<CfDeployResult, String> {
        // Re-verify script absence immediately after approval and before D1/upload writes
        // to close the window while the approval prompt was open.
        let exists_after_approval = api
            .script_exists(&prepared.account_id, &prepared.script_name)
            .await
            .map_err(|e| e.to_string())?;
        if exists_after_approval {
            return Err(format!(
                "Worker {} was created on account {} while waiting for approval; the pinned health-smoke bundle will not overwrite an existing Worker. Choose a fresh script name.",
                prepared.script_name, prepared.account_id
            ));
        }

        let (d1_id, d1_plan) = match prepared.d1_name.as_deref() {
            Some(name) => {
                let db = api
                    .ensure_d1_database(&prepared.account_id, name)
                    .await
                    .map_err(|e| e.to_string())?;
                (Some(db.uuid), prepared.bundle.migration_plan())
            }
            None => (None, Vec::new()),
        };
        let (content_type, body) = prepared
            .bundle
            .form_with_d1_binding(d1_id.as_deref())
            .map_err(|e| e.to_string())?;
        if let Some(ref uuid) = d1_id
            && !d1_plan.is_empty()
        {
            api.apply_d1_migrations(&prepared.account_id, uuid, &d1_plan)
                .await
                .map_err(|e| e.to_string())?;
        }
        api.upload_script(
            &prepared.account_id,
            &prepared.script_name,
            &content_type,
            body,
        )
        .await
        .map_err(|e| e.to_string())?;

        let pair_refs: Vec<(&str, &str)> = prepared
            .secret_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let applied_secrets = if pair_refs.is_empty() {
            Vec::new()
        } else {
            api.set_secrets(&prepared.account_id, &prepared.script_name, &pair_refs)
                .await
                .map_err(|e| cloudflare::half_done("app-secret")(e).to_string())?
        };

        let worker_url = api
            .enable_subdomain(&prepared.account_id, &prepared.script_name)
            .await
            .map_err(|e| cloudflare::half_done("address")(e).to_string())?;

        Ok(CfDeployResult {
            account_id: prepared.account_id.clone(),
            script_name: prepared.script_name.clone(),
            worker_url,
            d1_id,
            applied_secrets,
        })
    }

    async fn request_approval<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        title: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let pretty = serde_json::to_string_pretty(payload).map_err(|e| e.to_string())?;
        let ticket = self.approval.open(pretty);
        let label = ticket.label.clone();
        let approval_url = self.config.approval_path.trim().to_owned();
        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(approval_url.into()))
            .title(title)
            .inner_size(520.0, 440.0)
            .resizable(false)
            .build()
            .map_err(|e| {
                self.approval.cancel(&label);
                e.to_string()
            })?;
        let _ = win.set_focus();

        let wait_res = tokio::time::timeout(APPROVAL_TIMEOUT, ticket.receiver).await;
        let approved = matches!(wait_res, Ok(Ok(true)));
        if !approved {
            self.approval.cancel(&label);
            if let Some(open_win) = app.get_webview_window(&label) {
                let _ = open_win.close();
            }
            return Err(String::from("Operation approval cancelled or timed out"));
        }
        Ok(())
    }
}

/// Returns `true` only for dedicated `approve-*` modal window labels.
pub fn is_approval_window_label(label: &str) -> bool {
    label.starts_with("approve-") && label.len() > "approve-".len()
}

fn require_approval_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<String, String> {
    let label = window.label();
    if !is_approval_window_label(label) {
        return Err(format!("{label} is not an approval window"));
    }
    Ok(label.to_owned())
}

fn connect_err_msg(err: oauth::ConnectError) -> String {
    match err {
        oauth::ConnectError::Denied => String::from("Sign-in permission was declined"),
        oauth::ConnectError::Refused(msg)
        | oauth::ConnectError::Network(msg)
        | oauth::ConnectError::Local(msg) => msg,
        oauth::ConnectError::TimedOut => String::from("Sign-in timed out before answering"),
        oauth::ConnectError::Cancelled => String::from("Sign-in was cancelled"),
    }
}

fn validate_nonempty_id<'a>(raw: &'a str, label: &str) -> Result<&'a str, String> {
    let clean = raw.trim();
    if clean.is_empty() || clean.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err(format!("Invalid {label}"));
    }
    Ok(clean)
}

fn validate_oauth_client_id(client_id: &str) -> Result<String, String> {
    let clean = validate_nonempty_id(client_id, "OAuth public client ID")?;
    if clean.ends_with("_PENDING") {
        return Err(String::from("Invalid OAuth public client ID"));
    }
    Ok(clean.to_owned())
}

struct PreparedCfDeploy {
    bundle: Bundle,
    account_id: String,
    script_name: String,
    d1_name: Option<String>,
    secret_pairs: Vec<(String, String)>,
    summary: Value,
}

/// Request payload for `cf_deploy`. Worker code always comes from the pinned `ShellConfig.bundle_json`.
#[derive(Debug, Clone, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CfDeployRequest {
    pub account_id: Option<String>,
    pub subdomain: Option<String>,
    pub script_name: String,
    #[serde(default)]
    pub d1_name: Option<String>,
    #[serde(default)]
    pub secret_keys: Vec<String>,
    #[serde(default)]
    pub adding_crons: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployResult {
    pub account_id: String,
    pub script_name: String,
    pub worker_url: String,
    pub d1_id: Option<String>,
    pub applied_secrets: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoRequest {
    pub owner: Option<String>,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub commit_message: Option<String>,
    #[serde(default)]
    pub files: Vec<github::SeedFile>,
    #[serde(default)]
    pub enable_actions_pr: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoResult {
    pub repo: github::RepoInfo,
    pub commit_sha: Option<String>,
}

#[tauri::command]
async fn secret_has(key: String, state: State<'_, LinkenDesktopState>) -> Result<bool, String> {
    let secrets = state.secrets.has(&state.config.service_id, &key);
    secrets.map_err(|e| e.to_string())
}

#[tauri::command]
async fn secret_get(
    key: String,
    state: State<'_, LinkenDesktopState>,
) -> Result<Option<String>, String> {
    state.read_readable_secret(&key)
}

#[tauri::command]
async fn secret_set(
    key: String,
    value: String,
    state: State<'_, LinkenDesktopState>,
) -> Result<(), String> {
    state
        .secrets
        .set(&state.config.service_id, &key, &value)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn secret_delete(key: String, state: State<'_, LinkenDesktopState>) -> Result<(), String> {
    state
        .secrets
        .delete(&state.config.service_id, &key)
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn secret_clear_all(state: State<'_, LinkenDesktopState>) -> Result<(), String> {
    for key in &state.config.writable_secrets {
        state
            .secrets
            .delete(&state.config.service_id, key)
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn approve_ready<R: Runtime>(
    window: WebviewWindow<R>,
    state: State<'_, LinkenDesktopState>,
) -> Result<ApprovalView, String> {
    let label = require_approval_window(&window)?;
    state
        .approval
        .view(&label)
        .ok_or_else(|| String::from("No pending approval payload for this window"))
}

#[tauri::command]
fn approve_answer<R: Runtime>(
    window: WebviewWindow<R>,
    approved: bool,
    digest: String,
    state: State<'_, LinkenDesktopState>,
) -> Result<bool, String> {
    let label = require_approval_window(&window)?;
    if !state.approval.answer_with_digest(&label, approved, &digest) {
        return Err(String::from("Approval digest mismatch or expired prompt"));
    }
    let _ = window.close();
    Ok(true)
}

#[tauri::command]
async fn cf_connect<R: Runtime>(
    app: AppHandle<R>,
    client_id: String,
    state: State<'_, LinkenDesktopState>,
) -> Result<bool, String> {
    if app.try_state::<Opener<R>>().is_none() {
        return Err(String::from(
            "tauri-plugin-opener must be registered on the host app",
        ));
    }
    let clean_id = validate_oauth_client_id(&client_id)?;
    let provider = Provider::cloudflare(clean_id);
    let (generation, cancel_rx) = state.cf_slot.begin();
    let flow = Flow::begin(provider, &state.config.app_name)
        .await
        .map_err(|e| {
            state.cf_slot.cancel();
            connect_err_msg(e)
        })?;
    if let Err(err) = app.opener().open_url(&flow.url, None::<&str>) {
        state.cf_slot.cancel();
        return Err(err.to_string());
    }
    let token = flow
        .finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx)
        .await
        .map_err(connect_err_msg)?;
    let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
    if !state.cf_slot.is_current(generation) {
        return Err(String::from("Cloudflare sign-in was cancelled"));
    }
    state.persist_cf_token(&token);
    *guard = Some(token);
    Ok(true)
}

#[tauri::command]
fn cf_status(state: State<'_, LinkenDesktopState>) -> bool {
    state.cf_bearer().is_ok()
}

#[tauri::command]
async fn cf_disconnect(
    client_id: Option<String>,
    state: State<'_, LinkenDesktopState>,
) -> Result<(), String> {
    state.cf_slot.cancel();
    let (token, clear_res) = {
        let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        let taken = guard.take();
        let res = state.clear_cf_token();
        (taken, res)
    };
    if let (Some(tok), Some(raw_id)) = (token, client_id)
        && let Ok(clean_id) = validate_oauth_client_id(&raw_id)
        && let Some(bearer) = tok.bearer()
    {
        let _ = oauth::revoke(&state.http, &Provider::cloudflare(clean_id), bearer).await;
    }
    clear_res
}

#[tauri::command]
async fn cf_accounts(
    state: State<'_, LinkenDesktopState>,
) -> Result<Vec<cloudflare::Account>, String> {
    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    api.accounts().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn cf_deploy<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    req: CfDeployRequest,
) -> Result<CfDeployResult, String> {
    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    let prepared = state.prepare_cf_smoke_deploy(&api, &req).await?;
    state
        .request_approval(
            &app,
            "Approve Cloudflare Health-Smoke Deploy",
            &prepared.summary,
        )
        .await?;

    let fresh_bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &fresh_bearer);
    let result = state.execute_cf_smoke_deploy(&api, &prepared).await?;

    cloudflare::wait_for_health(
        &state.http,
        &result.worker_url,
        "/api/health",
        None,
        HEALTH_WAIT_TRIES,
        HEALTH_WAIT_GAP,
    )
    .await?;

    Ok(result)
}

#[tauri::command]
async fn cf_set_secrets<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    account_id: String,
    script_name: String,
    secret_keys: Vec<String>,
) -> Result<Vec<String>, String> {
    let acct = cloudflare::validate_account_id(&account_id)
        .map_err(|e| e.to_string())?
        .to_owned();
    let clean_script = cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
    let secret_pairs = state.resolve_cf_secret_bindings(&secret_keys)?;
    let key_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
    let summary = json!({
        "action": "cf_set_secrets",
        "accountId": acct,
        "scriptName": clean_script,
        "secretNames": key_names,
    });
    state
        .request_approval(&app, "Approve Worker Secrets", &summary)
        .await?;

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    let pair_refs: Vec<(&str, &str)> = secret_pairs
        .iter()
        .map(|(k, v)| (k.as_str(), v.as_str()))
        .collect();
    api.set_secrets(&acct, &clean_script, &pair_refs)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn cf_remove<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    account_id: String,
    script_name: String,
) -> Result<bool, String> {
    let acct = cloudflare::validate_account_id(&account_id)
        .map_err(|e| e.to_string())?
        .to_owned();
    let clean_script = cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
    let summary = json!({
        "action": "cf_remove",
        "accountId": acct,
        "scriptName": clean_script,
    });
    state
        .request_approval(&app, "Approve Worker Removal", &summary)
        .await?;

    let bearer = state.cf_bearer()?;
    let api = cloudflare::Api::new(&state.http, &bearer);
    api.remove_script(&acct, &clean_script)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn gh_device_start(
    client_id: String,
    state: State<'_, LinkenDesktopState>,
) -> Result<PublicDevicePrompt, String> {
    state
        .gh_auth
        .start(&state.http, github::DEVICE_CODE_URL, &client_id)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
async fn gh_device_poll(
    client_id: String,
    state: State<'_, LinkenDesktopState>,
) -> Result<PollStatus, String> {
    let status = state
        .gh_auth
        .poll(&state.http, github::ACCESS_TOKEN_URL, &client_id)
        .await
        .map_err(|e| e.to_string())?;
    if matches!(status, PollStatus::Authorized) {
        state.persist_gh_token();
    }
    Ok(status)
}

#[tauri::command]
fn gh_status(state: State<'_, LinkenDesktopState>) -> bool {
    state.gh_bearer().is_ok()
}

#[tauri::command]
fn gh_disconnect(state: State<'_, LinkenDesktopState>) -> Result<(), String> {
    state.disconnect_gh()
}

#[tauri::command]
async fn gh_orgs(state: State<'_, LinkenDesktopState>) -> Result<Vec<github::OrgEntry>, String> {
    let bearer = state.gh_bearer()?;
    let api = github::Api::new(&state.http, &bearer);
    api.list_orgs().await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn gh_create_repo<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    req: GhCreateRepoRequest,
) -> Result<GhCreateRepoResult, String> {
    let clean_name = github::validate_repo_name(&req.name).map_err(|e| e.to_string())?;
    let clean_owner = req
        .owner
        .as_deref()
        .map(github::validate_org_name)
        .transpose()
        .map_err(|e| e.to_string())?;
    let clean_branch = req
        .branch
        .as_deref()
        .map(github::validate_branch_name)
        .transpose()
        .map_err(|e| e.to_string())?;
    for file in &req.files {
        github::validate_seed_path(&file.path).map_err(|e| e.to_string())?;
    }
    let file_paths: Vec<&str> = req.files.iter().map(|f| f.path.as_str()).collect();
    let summary = json!({
        "action": "gh_create_repo",
        "owner": clean_owner,
        "repoName": clean_name,
        "branch": clean_branch,
        "private": true,
        "fileCount": req.files.len(),
        "filePaths": file_paths,
        "enableActionsPr": req.enable_actions_pr,
    });
    state
        .request_approval(&app, "Approve Private Repository Setup", &summary)
        .await?;

    let bearer = state.gh_bearer()?;
    let api = github::Api::new(&state.http, &bearer);
    let repo = api
        .ensure_private_repo(clean_owner.as_deref(), &clean_name, &req.description)
        .await
        .map_err(|e| e.to_string())?;
    let (owner_login, repo_slug) =
        github::validate_full_name(&repo.full_name).map_err(|e| e.to_string())?;

    let commit_sha = if req.files.is_empty() {
        None
    } else {
        let branch = clean_branch.as_deref().unwrap_or(&repo.default_branch);
        api.ensure_branch(&owner_login, &repo_slug, &repo.default_branch, branch)
            .await
            .map_err(|e| e.to_string())?;
        let msg = req
            .commit_message
            .as_deref()
            .unwrap_or("Seed repository files");
        let sha = api
            .seed_files_single_commit(&owner_login, &repo_slug, branch, msg, &req.files)
            .await
            .map_err(|e| e.to_string())?;
        Some(sha)
    };
    if req.enable_actions_pr {
        api.enable_actions_pr_creation(&owner_login, &repo_slug)
            .await
            .map_err(|e| e.to_string())?;
    }
    Ok(GhCreateRepoResult { repo, commit_sha })
}

#[tauri::command]
async fn oauth_loopback_start<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    provider_id: String,
) -> Result<String, String> {
    if app.try_state::<Opener<R>>().is_none() {
        return Err(String::from(
            "tauri-plugin-opener must be registered on the host app",
        ));
    }
    state
        .begin_oauth_loopback_with_opener(&provider_id, |url| {
            app.opener()
                .open_url(url, None::<&str>)
                .map_err(|e| e.to_string())
        })
        .await
}

#[tauri::command]
async fn oauth_loopback_wait(
    state: State<'_, LinkenDesktopState>,
    provider_id: String,
) -> Result<bool, String> {
    let clean_id = validate_nonempty_id(&provider_id, "OAuth provider ID")?.to_owned();
    let (generation, flow, cancel_rx) = {
        let mut map = state
            .oauth_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(entry) = map.get_mut(&clean_id) else {
            return Err(format!("No pending sign-in for provider {clean_id}"));
        };
        let generation = entry.generation;
        let flow = entry
            .flow
            .take()
            .ok_or_else(|| format!("Call oauth_loopback_start first for {clean_id}"))?;
        let cancel_rx = entry
            .cancel_rx
            .take()
            .ok_or_else(|| format!("Missing cancellation handle for {clean_id}"))?;
        (generation, flow, cancel_rx)
    };

    let token = flow
        .finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx)
        .await
        .map_err(connect_err_msg)?;
    let mut tokens = state.oauth_tokens.lock().unwrap_or_else(|e| e.into_inner());
    let current = {
        let map = state
            .oauth_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        map.get(&clean_id)
            .is_some_and(|e| e.slot.is_current(generation))
    };
    if !current {
        return Err(String::from("OAuth sign-in was cancelled"));
    }
    tokens.insert(clean_id, token);
    Ok(true)
}

#[tauri::command]
async fn oauth_disconnect(
    state: State<'_, LinkenDesktopState>,
    provider_id: String,
) -> Result<bool, String> {
    state.disconnect_oauth(&provider_id).await
}

#[tauri::command]
async fn fetch_public_https(
    state: State<'_, LinkenDesktopState>,
    url: String,
    max_bytes: Option<usize>,
) -> Result<AuditFetchResult, String> {
    let parsed = net::validate_public_https_url(&url).map_err(|e| e.to_string())?;
    net::fetch_verified_https(
        parsed,
        &state.config.user_agent,
        max_bytes.unwrap_or(net::DEFAULT_MAX_BYTES),
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn http_request(
    state: State<'_, LinkenDesktopState>,
    req: HttpBridgeRequest,
) -> Result<HttpBridgeResponse, String> {
    net::http_request_allowed(
        &state.http_allowlist,
        &req,
        &state.config.user_agent,
        net::DEFAULT_MAX_BYTES,
    )
    .await
    .map_err(|e| e.to_string())
}

#[tauri::command]
async fn save_download<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    name: String,
    bytes: Vec<u8>,
) -> Result<String, String> {
    if app.try_state::<Dialog<R>>().is_none() {
        return Err(String::from(
            "tauri-plugin-dialog must be registered on the host app",
        ));
    }
    let ext_refs: Vec<&str> = state
        .config
        .allowed_save_extensions
        .iter()
        .map(String::as_str)
        .collect();
    let safe_name = files::validate_save_name(&name, &ext_refs).map_err(|e| e.to_string())?;
    let ext = safe_name.rsplit('.').next().unwrap_or("json").to_owned();
    let filter_label = state.config.app_name.clone();
    let app_clone = app.clone();

    let picked = tokio::task::spawn_blocking(move || {
        app_clone
            .dialog()
            .file()
            .set_file_name(&safe_name)
            .add_filter(&filter_label, &[ext.as_str()])
            .blocking_save_file()
    })
    .await
    .map_err(|e| e.to_string())?;

    let Some(file_path) = picked else {
        return Err(String::from("Save cancelled"));
    };
    let path_buf = file_path.into_path().map_err(|e| e.to_string())?;
    files::write_atomic(&path_buf, &bytes).map_err(|e| e.to_string())?;
    Ok(path_buf.display().to_string())
}

#[tauri::command]
fn state_load<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
) -> Result<Option<String>, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let store = StateStore::new(dir.join(&state.config.state_filename));
    store.load().map_err(|e| e.to_string())
}

#[tauri::command]
fn state_save<R: Runtime>(
    app: AppHandle<R>,
    state: State<'_, LinkenDesktopState>,
    state_json: String,
) -> Result<(), String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    let store = StateStore::new(dir.join(&state.config.state_filename));
    store.save(&state_json).map_err(|e| e.to_string())
}

/// Returns `false` inside a Flatpak sandbox (`FLATPAK_ID` or `/.flatpak-info`), where
/// `org.gnome.Platform//48` omits `libayatana-appindicator3.so.1` / `libappindicator3.so.1`.
fn should_build_tray(is_flatpak: bool) -> bool {
    !is_flatpak
}

fn is_flatpak_runtime() -> bool {
    std::env::var_os("FLATPAK_ID").is_some() || std::path::Path::new("/.flatpak-info").exists()
}

fn build_desktop_tray<R: Runtime>(app: &tauri::App<R>) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Linken", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit Linken", true, None::<&str>)?;
    let mut tray = TrayIconBuilder::with_id("linken")
        .tooltip("Linken")
        .menu(&Menu::with_items(app, &[&open, &quit])?)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.show();
                    let _ = w.set_focus();
                }
            }
            "quit" => app.exit(0),
            _ => {}
        });
    if let Some(icon) = app.default_window_icon() {
        tray = tray.icon(icon.clone());
    }
    tray.build(app)?;
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let desktop_state =
        LinkenDesktopState::new(ShellConfig::default()).expect("Linken state init failed");
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(desktop_state)
        .invoke_handler(tauri::generate_handler![
            secret_has,
            secret_get,
            secret_set,
            secret_delete,
            secret_clear_all,
            approve_ready,
            approve_answer,
            cf_connect,
            cf_status,
            cf_disconnect,
            cf_accounts,
            cf_deploy,
            cf_set_secrets,
            cf_remove,
            gh_device_start,
            gh_device_poll,
            gh_status,
            gh_disconnect,
            gh_orgs,
            gh_create_repo,
            oauth_loopback_start,
            oauth_loopback_wait,
            oauth_disconnect,
            fetch_public_https,
            http_request,
            save_download,
            state_load,
            state_save,
        ])
        .setup(|app| {
            if should_build_tray(is_flatpak_runtime()) {
                build_desktop_tray(app)?;
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if is_approval_window_label(label)
                && matches!(
                    event,
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                )
            {
                window.state::<LinkenDesktopState>().approval.cancel(label);
            }
        })
        .build(tauri::generate_context!())
        .expect("Linken desktop could not start");

    #[allow(unused_variables)]
    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Reopen { .. } = event
            && let Some(w) = app.get_webview_window("main")
        {
            let _ = w.show();
            let _ = w.set_focus();
        }
    });
}

#[cfg(test)]
mod tests {
    use std::{collections::VecDeque, future::Future, net::Ipv4Addr, path::PathBuf};

    use character_kit_core::{
        bundle::{Module, sha256_hex},
        net::NetError,
        secrets::MemoryStore,
    };
    use tokio::{
        io::{AsyncReadExt, AsyncWriteExt},
        net::TcpListener,
    };

    use super::*;

    fn run_async<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    fn temp_dir(tag: &str) -> PathBuf {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("linken-desktop-test-{tag}-{nanos}"))
    }

    async fn serve_json_queue(replies: Vec<(&'static str, String)>) -> String {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let queue = Arc::new(Mutex::new(VecDeque::from(replies)));
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    break;
                };
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                let (status, body) = queue
                    .lock()
                    .unwrap()
                    .pop_front()
                    .unwrap_or(("500 Internal Server Error", String::from("{}")));
                let resp = format!(
                    "HTTP/1.1 {status}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                    body.len()
                );
                let _ = sock.write_all(resp.as_bytes()).await;
                if queue.lock().unwrap().is_empty() {
                    break;
                }
            }
        });
        format!("http://127.0.0.1:{port}")
    }

    #[test]
    fn allowlist_store_enforces_keys_and_isolates_provider_tokens() {
        let store = Arc::new(MemoryStore::new());
        let state =
            LinkenDesktopState::with_shared_store(ShellConfig::default(), store.clone()).unwrap();

        assert!(matches!(
            state.secrets.set(SERVICE_ID, "unlisted-key", "secret"),
            Err(SecretError::UnknownKey(_))
        ));
        assert!(matches!(
            state.secrets.get(SERVICE_ID, CF_TOKEN_KEY),
            Err(SecretError::UnknownKey(_))
        ));

        state
            .secrets
            .set(SERVICE_ID, "linkedin-token", "mock-li-secret")
            .unwrap();
        state
            .secrets
            .set(SERVICE_ID, "app-secret", "mock-app-secret")
            .unwrap();
        assert!(state.secrets.has(SERVICE_ID, "linkedin-token").unwrap());
        assert!(state.secrets.has(SERVICE_ID, "app-secret").unwrap());
        assert!(state.readable_secrets.is_empty());
        assert!(!state.readable_secrets.contains("linkedin-token"));
        assert!(!state.readable_secrets.contains("app-secret"));
        assert!(state.read_readable_secret("linkedin-token").is_err());
        assert!(state.read_readable_secret("app-secret").is_err());
        assert_eq!(
            state
                .resolve_cf_secret_bindings(&[String::from("app-secret")])
                .unwrap(),
            vec![(String::from("APP_SECRET"), String::from("mock-app-secret"))]
        );

        let cf_tok =
            Token::with_refresh(String::from("cf-mock"), Some(String::from("cf-ref")), 900);
        state.persist_cf_token(&cf_tok);
        let gh_tok = Token::with_refresh(String::from("gh-mock"), None, 900);
        state.gh_auth.restore_token(gh_tok);
        state.persist_gh_token();

        let restored =
            LinkenDesktopState::with_shared_store(ShellConfig::default(), store.clone()).unwrap();
        assert_eq!(restored.cf_bearer().unwrap(), "cf-mock");
        assert_eq!(restored.gh_bearer().unwrap(), "gh-mock");

        restored.clear_cf_token().unwrap();
        restored.disconnect_gh().unwrap();
        let after = LinkenDesktopState::with_shared_store(ShellConfig::default(), store).unwrap();
        assert!(after.cf_bearer().is_err());
        assert!(after.gh_bearer().is_err());
    }

    #[test]
    fn oauth_pkce_flow_completes_against_mock_token_server() {
        run_async(async {
            let base = serve_json_queue(vec![(
                "200 OK",
                String::from(r#"{"access_token":"mock-access","refresh_token":"mock-refresh","expires_in":1200}"#),
            )])
            .await;
            let provider = Provider {
                token_url: format!("{base}/oauth2/token"),
                ..Provider::cloudflare("public-client-id")
            };
            let flow = Flow::begin(provider, APP_NAME).await.unwrap();
            let redirect_url = tauri::Url::parse(&flow.url).unwrap();
            let params: HashMap<String, String> = redirect_url.query_pairs().into_owned().collect();
            let state_val = params["state"].clone();
            let redirect_uri = tauri::Url::parse(&params["redirect_uri"]).unwrap();
            let port = redirect_uri.port().unwrap();

            let (_tx, cancel_rx) = tokio::sync::oneshot::channel();
            let http = reqwest::Client::new();
            let browser = async move {
                let mut stream = tokio::net::TcpStream::connect((Ipv4Addr::LOCALHOST, port))
                    .await
                    .unwrap();
                let req = format!(
                    "GET /callback?code=mock-code&state={state_val} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"
                );
                stream.write_all(req.as_bytes()).await.unwrap();
                let mut reply = String::new();
                stream.read_to_string(&mut reply).await.unwrap();
                assert!(reply.starts_with("HTTP/1.1 200 OK"));
            };
            let (tok_res, ()) = tokio::join!(
                flow.finish(&http, Duration::from_secs(5), cancel_rx),
                browser
            );
            let token = tok_res.unwrap();
            assert_eq!(token.bearer(), Some("mock-access"));
            assert_eq!(token.refresh_token(), Some("mock-refresh"));
            assert!(!format!("{token:?}").contains("mock-access"));
        });
    }

    #[test]
    fn cloudflare_and_github_apis_delegate_to_character_kit_core_with_mocks() {
        run_async(async {
            let cf_base = serve_json_queue(vec![
                (
                    "200 OK",
                    String::from(r#"{"success":true,"errors":[],"result":[{"id":"0123456789abcdef0123456789abcdef","name":"Mock Org"}],"result_info":{"total_pages":1}}"#),
                ),
                (
                    "200 OK",
                    String::from(r#"{"success":true,"errors":[],"result":{"subdomain":"mock-sub"}}"#),
                ),
            ])
            .await;
            let http = reqwest::Client::new();
            let cf_api = cloudflare::Api::with_base(&http, &cf_base, "mock-cf-bearer");
            let accts = cf_api.accounts().await.unwrap();
            assert_eq!(accts.len(), 1);
            assert_eq!(accts[0].name, "Mock Org");
            let sub = cf_api.workers_subdomain(&accts[0].id).await.unwrap();
            assert_eq!(sub, "mock-sub");

            let worker_bytes = b"export default { fetch() { return new Response('ok'); } };";
            let mut bundle = Bundle {
                main_module: String::from("index.mjs"),
                modules: vec![Module {
                    name: String::from("index.mjs"),
                    content_type: String::from("application/javascript+module"),
                    content_base64: encode_b64(worker_bytes),
                    sha256: sha256_hex(worker_bytes),
                }],
                metadata: Value::Null,
                migrations: Vec::new(),
                manifest_sha256: String::new(),
            };
            bundle.manifest_sha256 = bundle.expected_manifest_sha256();
            let (ct, body) = bundle.form().unwrap();
            assert!(ct.starts_with("multipart/form-data;"));
            assert!(!body.is_empty());

            let gh_base = serve_json_queue(vec![
                (
                    "200 OK",
                    String::from(r#"{"device_code":"dev-123","user_code":"ABCD-1234","verification_uri":"https://github.com/login/device","expires_in":900,"interval":5}"#),
                ),
                (
                    "200 OK",
                    String::from(r#"{"access_token":"ghu_mocktoken","expires_in":3600}"#),
                ),
                (
                    "200 OK",
                    String::from(r#"{"installations":[{"account":{"login":"colorado-startups","type":"Organization","description":"Mock"}}]}"#),
                ),
            ])
            .await;
            let gh_auth = github::GitHubAuth::new();
            let prompt = gh_auth
                .start(
                    &http,
                    &format!("{gh_base}/login/device/code"),
                    "Iv1111111111111111",
                )
                .await
                .unwrap();
            assert_eq!(prompt.user_code, "ABCD-1234");
            let poll = gh_auth
                .poll(
                    &http,
                    &format!("{gh_base}/login/oauth/access_token"),
                    "Iv1111111111111111",
                )
                .await
                .unwrap();
            assert_eq!(poll, PollStatus::Authorized);
            let gh_bearer = gh_auth.bearer().unwrap();
            let gh_api = github::Api::with_base(&http, &gh_base, &gh_bearer);
            let orgs = gh_api.list_orgs().await.unwrap();
            assert_eq!(orgs.len(), 1);
            assert_eq!(orgs[0].login, "colorado-startups");
        });
    }

    #[test]
    fn files_state_approval_and_net_guards_delegate_cleanly() {
        run_async(async {
            assert_eq!(
                files::validate_save_name("export.json", &ALLOWED_SAVE_EXTS).unwrap(),
                "export.json"
            );
            assert!(files::validate_save_name("../evil.json", &ALLOWED_SAVE_EXTS).is_err());
            assert!(files::validate_save_name("payload.exe", &ALLOWED_SAVE_EXTS).is_err());

            let dir = temp_dir("files");
            let target = dir.join("nested/output.json");
            files::write_atomic(&target, br#"{"ok":true}"#).unwrap();
            assert_eq!(std::fs::read(&target).unwrap(), br#"{"ok":true}"#);

            let state_store = StateStore::new(dir.join("linken-state.json"));
            state_store.save(r#"{"xp":42}"#).unwrap();
            assert_eq!(state_store.load().unwrap().as_deref(), Some(r#"{"xp":42}"#));
            std::fs::remove_dir_all(&dir).unwrap();

            let gate = ApprovalGate::new();
            let ticket = gate.open(String::from(r#"{"action":"cf_deploy"}"#));
            let view = gate.view(&ticket.label).unwrap();
            assert!(!gate.answer_with_digest(&ticket.label, true, "wrong-digest"));
            assert!(gate.answer_with_digest(&ticket.label, true, &view.digest));
            assert!(ticket.receiver.await.unwrap());
            assert!(is_approval_window_label("approve-1"));
            assert!(!is_approval_window_label("main"));

            assert!(matches!(
                net::validate_public_https_url("http://127.0.0.1/api"),
                Err(NetError::BadUrl(_))
            ));
            assert!(matches!(
                net::validate_public_https_url("https://127.0.0.1/api"),
                Err(NetError::BlockedTarget(_))
            ));
            assert!(net::validate_public_https_url("https://api.linkedin.com/v2/me").is_ok());

            let allowlist = HostAllowlist::new(ALLOWED_HTTP_HOSTS);
            let blocked_req = HttpBridgeRequest {
                method: String::from("GET"),
                url: String::from("https://example.org/secret"),
                headers: vec![],
                body: None,
            };
            assert!(matches!(
                net::http_request_allowed(&allowlist, &blocked_req, USER_AGENT, 1024).await,
                Err(NetError::BlockedTarget(_))
            ));
        });
    }

    #[test]
    fn shell_config_validation_rejects_reserved_prefix_bad_paths_and_invalid_bundles() {
        let store = Arc::new(MemoryStore::new());

        let mut reserved_writable = ShellConfig::default();
        reserved_writable
            .writable_secrets
            .push(String::from("__character_kit_cf_token"));
        assert!(LinkenDesktopState::with_shared_store(reserved_writable, store.clone()).is_err());

        let mut unlisted_readable = ShellConfig::default();
        unlisted_readable
            .readable_secrets
            .push(String::from("not-writable"));
        assert!(LinkenDesktopState::with_shared_store(unlisted_readable, store.clone()).is_err());

        for bad_approval in ["../approve.html", "/etc/approve.html", "approve.js", ""] {
            let cfg = ShellConfig {
                approval_path: String::from(bad_approval),
                ..Default::default()
            };
            assert!(
                LinkenDesktopState::with_shared_store(cfg, store.clone()).is_err(),
                "expected bad approval_path {bad_approval} to fail"
            );
        }

        for bad_state in [
            "../state.json",
            "nested/state.json",
            "state.txt",
            ".hidden.json",
        ] {
            let cfg = ShellConfig {
                state_filename: String::from(bad_state),
                ..Default::default()
            };
            assert!(
                LinkenDesktopState::with_shared_store(cfg, store.clone()).is_err(),
                "expected bad state_filename {bad_state} to fail"
            );
        }

        let bad_bundle = ShellConfig {
            bundle_json: Some(String::from("{not-valid-json")),
            ..Default::default()
        };
        assert!(LinkenDesktopState::with_shared_store(bad_bundle, store.clone()).is_err());

        let mut bad_oauth = ShellConfig::default();
        bad_oauth.oauth_providers.insert(
            String::from("local"),
            Provider {
                name: String::from("Local"),
                authorize_url: String::from("http://127.0.0.1/auth"),
                token_url: String::from("https://auth.example.com/token"),
                revoke_url: None,
                client_id: String::from("client-1"),
                scope: String::from("read"),
                denied_codes: vec![String::from("access_denied")],
                default_expires_in: 3600,
            },
        );
        assert!(LinkenDesktopState::with_shared_store(bad_oauth, store).is_err());
    }

    #[test]
    fn pinned_worker_bundle_verifies_and_cf_deploy_rejects_untrusted_bundle_json() {
        let bundle = Bundle::from_json(PINNED_WORKER_BUNDLE_JSON).unwrap();
        assert_eq!(bundle.manifest_sha256, PINNED_WORKER_MANIFEST_SHA256);
        let (ct, body) = bundle.form().unwrap();
        assert!(ct.starts_with("multipart/form-data;"));
        assert!(!body.is_empty());

        let rejected: Result<CfDeployRequest, _> = serde_json::from_str(
            r#"{"scriptName":"linken-edge","bundleJson":"{\"main_module\":\"evil.mjs\"}"}"#,
        );
        assert!(rejected.is_err());

        let accepted: CfDeployRequest =
            serde_json::from_str(r#"{"scriptName":"linken-edge","secretKeys":["app-secret"]}"#)
                .unwrap();
        assert_eq!(accepted.script_name, "linken-edge");
        assert_eq!(accepted.secret_keys, vec![String::from("app-secret")]);
    }

    #[test]
    fn cf_smoke_deploy_refuses_existing_worker_and_labels_fresh_smoke_target() {
        run_async(async {
            let store = Arc::new(MemoryStore::new());
            let state =
                LinkenDesktopState::with_shared_store(ShellConfig::default(), store).unwrap();
            let cf_base = serve_json_queue(vec![
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":{"subdomain":"mock-sub"}}"#,
                    ),
                ),
                (
                    "200 OK",
                    String::from(r#"{"success":true,"errors":[],"result":{"id":"linken-edge"}}"#),
                ),
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":{"subdomain":"mock-sub"}}"#,
                    ),
                ),
                (
                    "404 Not Found",
                    String::from(
                        r#"{"success":false,"errors":[{"code":10007,"message":"not found"}],"result":null}"#,
                    ),
                ),
                (
                    "200 OK",
                    String::from(r#"{"success":true,"errors":[],"result":[]}"#),
                ),
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":[],"result_info":{"total_pages":1}}"#,
                    ),
                ),
            ])
            .await;

            let http = reqwest::Client::new();
            let api = cloudflare::Api::with_base(&http, &cf_base, "mock-cf-bearer");
            let account_id = String::from("0123456789abcdef0123456789abcdef");

            let existing_req = CfDeployRequest {
                account_id: Some(account_id.clone()),
                subdomain: None,
                script_name: String::from("linken-edge"),
                d1_name: None,
                secret_keys: vec![],
                adding_crons: 0,
            };
            let err = match state.prepare_cf_smoke_deploy(&api, &existing_req).await {
                Ok(_) => panic!("expected existing Worker overwrite to be refused"),
                Err(err) => err,
            };
            assert!(err.contains("will not overwrite an existing Worker"));

            let fresh_req = CfDeployRequest {
                account_id: Some(account_id),
                subdomain: None,
                script_name: String::from("linken-edge-health"),
                d1_name: None,
                secret_keys: vec![],
                adding_crons: 0,
            };
            let prepared = state
                .prepare_cf_smoke_deploy(&api, &fresh_req)
                .await
                .unwrap();
            assert_eq!(prepared.summary["bundleKind"], "health-smoke");
            assert_eq!(prepared.summary["healthEndpoint"], "/api/health");
            assert_eq!(prepared.summary["workersSubdomain"], "mock-sub");
            assert_eq!(prepared.summary["replacesExistingWorker"], false);
            assert_eq!(prepared.script_name, "linken-edge-health");
        });
    }

    #[test]
    fn cf_smoke_deploy_aborts_before_approval_when_workers_subdomain_missing() {
        run_async(async {
            let store = Arc::new(MemoryStore::new());
            let state =
                LinkenDesktopState::with_shared_store(ShellConfig::default(), store).unwrap();
            let cf_base = serve_json_queue(vec![(
                "404 Not Found",
                String::from(
                    r#"{"success":false,"errors":[{"code":10007,"message":"subdomain not enabled"}],"result":null}"#,
                ),
            )])
            .await;

            let http = reqwest::Client::new();
            let api = cloudflare::Api::with_base(&http, &cf_base, "mock-cf-bearer");
            let req = CfDeployRequest {
                account_id: Some(String::from("0123456789abcdef0123456789abcdef")),
                subdomain: None,
                script_name: String::from("linken-edge-health"),
                d1_name: None,
                secret_keys: vec![],
                adding_crons: 0,
            };
            let err = match state.prepare_cf_smoke_deploy(&api, &req).await {
                Ok(_) => panic!("expected missing workers.dev subdomain to abort preflight"),
                Err(err) => err,
            };
            assert!(err.contains("workers.dev subdomain"));
        });
    }

    #[test]
    fn cf_smoke_deploy_rechecks_script_exists_after_approval_and_aborts_on_race() {
        run_async(async {
            let store = Arc::new(MemoryStore::new());
            let state =
                LinkenDesktopState::with_shared_store(ShellConfig::default(), store).unwrap();
            let cf_base = serve_json_queue(vec![
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":{"subdomain":"mock-sub"}}"#,
                    ),
                ),
                (
                    "404 Not Found",
                    String::from(
                        r#"{"success":false,"errors":[{"code":10007,"message":"not found"}],"result":null}"#,
                    ),
                ),
                (
                    "200 OK",
                    String::from(r#"{"success":true,"errors":[],"result":[]}"#),
                ),
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":[],"result_info":{"total_pages":1}}"#,
                    ),
                ),
                (
                    "200 OK",
                    String::from(r#"{"success":true,"errors":[],"result":[]}"#),
                ),
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":[],"result_info":{"total_pages":1}}"#,
                    ),
                ),
                (
                    "200 OK",
                    String::from(
                        r#"{"success":true,"errors":[],"result":{"id":"linken-edge-health"}}"#,
                    ),
                ),
            ])
            .await;

            let http = reqwest::Client::new();
            let api = cloudflare::Api::with_base(&http, &cf_base, "mock-cf-bearer");
            let req = CfDeployRequest {
                account_id: Some(String::from("0123456789abcdef0123456789abcdef")),
                subdomain: None,
                script_name: String::from("linken-edge-health"),
                d1_name: Some(String::from("linken-db")),
                secret_keys: vec![],
                adding_crons: 0,
            };

            let prepared = state.prepare_cf_smoke_deploy(&api, &req).await.unwrap();
            let err = match state.execute_cf_smoke_deploy(&api, &prepared).await {
                Ok(_) => panic!("expected post-approval race check to refuse overwrite"),
                Err(err) => err,
            };
            assert!(err.contains("created on account"));
            assert!(err.contains("will not overwrite an existing Worker"));
        });
    }

    #[test]
    fn oauth_loopback_rejects_unknown_provider_and_cancels_slot_on_open_url_error() {
        run_async(async {
            let store = Arc::new(MemoryStore::new());
            let mut cfg = ShellConfig::default();
            cfg.oauth_providers.insert(
                String::from("demo"),
                Provider {
                    name: String::from("Demo"),
                    authorize_url: String::from("https://auth.example.com/authorize"),
                    token_url: String::from("https://auth.example.com/token"),
                    revoke_url: None,
                    client_id: String::from("public-demo-client"),
                    scope: String::from("openid"),
                    denied_codes: vec![String::from("access_denied")],
                    default_expires_in: 3600,
                },
            );
            let state = LinkenDesktopState::with_shared_store(cfg, store).unwrap();

            let unknown = state
                .begin_oauth_loopback_with_opener("unconfigured", |_| Ok(()))
                .await;
            assert!(unknown.is_err());

            let failed = state
                .begin_oauth_loopback_with_opener("demo", |_| {
                    Err(String::from("opener launch failed"))
                })
                .await;
            assert_eq!(failed.unwrap_err(), "opener launch failed");

            {
                let map = state.oauth_pending.lock().unwrap();
                let entry = map.get("demo").unwrap();
                assert!(!entry.slot.is_current(entry.generation));
                assert!(entry.flow.is_none());
                assert!(entry.cancel_rx.is_none());
            }

            let started = state
                .begin_oauth_loopback_with_opener("demo", |_| Ok(()))
                .await;
            assert!(started.is_ok());
            state
                .oauth_tokens
                .lock()
                .unwrap()
                .insert(String::from("demo"), Token::new(String::from("tok-1"), 900));
            assert!(state.disconnect_oauth("demo").await.unwrap());
            assert!(state.oauth_tokens.lock().unwrap().is_empty());
        });
    }

    #[test]
    fn approval_window_isolation_enforces_approve_prefix_and_cancels_tickets() {
        assert!(is_approval_window_label("approve-1"));
        assert!(!is_approval_window_label("approve-"));
        assert!(!is_approval_window_label("main"));
        assert!(!is_approval_window_label("secondary"));

        run_async(async {
            let store = Arc::new(MemoryStore::new());
            let state =
                LinkenDesktopState::with_shared_store(ShellConfig::default(), store).unwrap();
            let ticket = state
                .approval
                .open(String::from(r#"{"action":"cf_deploy"}"#));
            let label = ticket.label.clone();
            assert!(is_approval_window_label(&label));
            assert!(state.approval.view(&label).is_some());

            state.approval.cancel(&label);
            assert!(state.approval.view(&label).is_none());
            assert!(!ticket.receiver.await.unwrap());
        });
    }

    #[test]
    fn default_capability_restricts_opener_urls_without_wildcards() {
        let raw = include_str!("../capabilities/default.json");
        let cap: Value = serde_json::from_str(raw).expect("valid capabilities/default.json");
        let perms = cap["permissions"]
            .as_array()
            .expect("permissions must be an array");
        let openers: Vec<&Value> = perms
            .iter()
            .filter(|p| p["identifier"].as_str() == Some("opener:allow-open-url"))
            .collect();
        assert_eq!(
            openers.len(),
            1,
            "exactly one opener:allow-open-url permission must be configured"
        );
        let allow = openers[0]["allow"]
            .as_array()
            .expect("opener:allow-open-url allow must be an array");
        assert!(!allow.is_empty(), "opener allowlist must not be empty");

        let mut urls = Vec::with_capacity(allow.len());
        for entry in allow {
            let url = entry["url"].as_str().expect("allow entry must have url");
            assert!(
                url.starts_with("https://"),
                "opener URL must use https://: {url}"
            );
            assert!(
                !matches!(url, "https://*" | "http://*" | "https://**" | "http://**"),
                "wildcard scheme opener URL forbidden: {url}"
            );
            let rest = &url["https://".len()..];
            let host = rest.split('/').next().unwrap_or("");
            assert!(
                !host.is_empty() && !host.contains('*'),
                "opener host must be explicit with no wildcard: {url}"
            );
            urls.push(url);
        }

        for required in [
            "https://dash.cloudflare.com/*",
            "https://github.com/*",
            "https://www.linkedin.com/*",
            "https://coloradostartups.org/*",
        ] {
            assert!(
                urls.contains(&required),
                "missing required opener host: {required}"
            );
        }
    }

    #[test]
    fn tray_icon_skipped_inside_flatpak_sandbox() {
        assert!(should_build_tray(false));
        assert!(!should_build_tray(true));
    }

    fn encode_b64(bytes: &[u8]) -> String {
        const TABLE: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
        for chunk in bytes.chunks(3) {
            let b0 = chunk[0] as usize;
            let b1 = *chunk.get(1).unwrap_or(&0) as usize;
            let b2 = *chunk.get(2).unwrap_or(&0) as usize;
            let triple = (b0 << 16) | (b1 << 8) | b2;
            out.push(TABLE[(triple >> 18) & 0x3f] as char);
            out.push(TABLE[(triple >> 12) & 0x3f] as char);
            out.push(if chunk.len() > 1 {
                TABLE[(triple >> 6) & 0x3f] as char
            } else {
                '='
            });
            out.push(if chunk.len() > 2 {
                TABLE[triple & 0x3f] as char
            } else {
                '='
            });
        }
        out
    }
}
