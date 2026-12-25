# Flectos Desktop

Desktop wrapper (Electron) for [Flectos](https://flectos.com) — encrypted messaging, voice & video calls, and encrypted Drive built on Nostr.

Client desktop (Electron) per [Flectos](https://flectos.com) — messaggistica cifrata, chiamate vocali e video e Drive cifrato costruiti su Nostr.

---

## Downloads / Pacchetti

Every release tag (`v*`) builds four packages automatically via GitHub Actions:

- **Linux (`x86_64`):** `Flectos-<version>-linux-x86_64.AppImage`
- **Windows (`x64`):** `Flectos-<version>-win-x64.exe` (NSIS installer)
- **macOS (Apple Silicon — M1/M2/M3/M4):** `Flectos-<version>-mac-arm64.dmg`
- **macOS (Intel):** `Flectos-<version>-mac-x64.dmg`
- **Checksums:** `SHA256SUMS.txt`

---

## Beta Notice (Unsigned Builds) / Nota Beta (Build non firmate)

**English**
- **Linux:** Run `chmod +x Flectos-*.AppImage && ./Flectos-*.AppImage`. Optionally verify with `sha256sum -c SHA256SUMS.txt`.
- **Windows:** On first launch SmartScreen may show *"Windows protected your PC"*. Click **More info → Run anyway**.
- **macOS:** Until Apple Developer notarization is enabled, Gatekeeper may warn that the app cannot be opened. Go to **System Settings → Privacy & Security → Open Anyway**, or run:
  ```bash
  xattr -cr /Applications/Flectos.app
  ```

**Italiano**
- **Linux:** Esegui `chmod +x Flectos-*.AppImage && ./Flectos-*.AppImage`. Puoi verificare il file con `sha256sum -c SHA256SUMS.txt`.
- **Windows:** Al primo avvio SmartScreen può mostrare *«Windows ha protetto il PC»*. Clicca **Ulteriori informazioni → Esegui comunque**.
- **macOS:** Finché non è attiva la notarizzazione Apple Developer, Gatekeeper può bloccare l'apertura. Vai su **Impostazioni di Sistema → Privacy e sicurezza → Apri comunque**, oppure esegui:
  ```bash
  xattr -cr /Applications/Flectos.app
  ```

---

## GitHub Secrets

- **Private `flectos-web` checkout (required if `mimmosowlo/flectos-web` is private):**
  - `FLECTOS_WEB_TOKEN` (Fine-grained PAT with `Contents: Read-only` access scoped only to `mimmosowlo/flectos-web`)

### Enabling Code Signing Later

No code changes are needed to enable signed & notarized releases. Add these secrets in GitHub → **Settings → Secrets and variables → Actions**:

- **macOS (Apple Developer ID + Notarization):**
  - `MAC_CSC_LINK` (base64 `.p12` certificate)
  - `MAC_CSC_KEY_PASSWORD`
  - `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` (or `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, `APPLE_TEAM_ID`)
- **Windows (Authenticode):**
  - `WIN_CSC_LINK` (base64 `.pfx` certificate)
  - `WIN_CSC_KEY_PASSWORD`

---

## Local Development / Sviluppo locale

```bash
npm install
npm run typecheck
npm test
npm run prepare:web   # builds flectos-web (local sibling checkout or remote clone)
npm start             # launches Flectos Desktop
npm run dist:linux    # builds release/Flectos-<version>-linux-x86_64.AppImage
```

Set `FLECTOS_WEB_DIR=/path/to/flectos-web` to build from a custom local checkout. Otherwise `scripts/prepare-web.mjs` uses the sibling `flectos-web` repo if present, or clones from `web-source.json`.

---

## Security Architecture

- Loads `flectos-web` strictly from the local bundle over privileged `app://flectos/` (zero remote app code).
- Enforces `contextIsolation: true`, `nodeIntegration: false`, `sandbox: true`, `webSecurity: true`, strict CSP + Trusted Types (`default`).
- IPC handlers validate `event.senderFrame.url` and expose no raw `ipcRenderer`.
- Local keys are encrypted with OS `safeStorage` (macOS Keychain, Windows DPAPI, Linux libsecret/KWallet) and refuse Linux `basic_text` fallback.
- Optional local PIN/password lock adds scrypt + AES-256-GCM encryption, auto-lock on system idle, and exponential backoff on wrong attempts.
- Optional `flectos.com` backend API calls (`/api/*`, `/.well-known/*`) are proxied strictly with origin/path/header allowlists and `redirect: 'error'`.

## License

[MIT](LICENSE)
