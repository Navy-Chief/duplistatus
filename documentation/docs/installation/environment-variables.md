

# Environment Variables {/* #environment-variables */}

The application supports the following environment variables for configuration:

| Variable                  | Description                                                                                 | Default                    |
|---------------------------|---------------------------------------------------------------------------------------------|:---------------------------|
| `NODE_EXTRA_CA_CERTS` | Absolute path to a mounted PEM certificate or CA bundle for outbound HTTPS trust. Set before the application starts; HTTPS still requires a valid certificate and hostname. | Unset |
| `PORT`                    | Port for the main web application                                                           | `9666`                     |
| `CRON_PORT`               | Port for the cron service (scheduling). If not set, uses `PORT + 1`                                      | `9667`                     |
| `CRON_BIND_HOST`          | Address the cron service listens on. Loopback is the default so the control API is not exposed.          | `127.0.0.1`                |
| `CRON_SERVICE_SECRET`     | Shared secret required for mutating cron-service routes when the service is not bound to loopback. The Next.js proxy forwards it as `X-Cron-Service-Secret`. | unset (required if not loopback) |
| `NODE_ENV`                | Node.js environment (`development` or `production`)                                         | `production`               |
| `NEXT_TELEMETRY_DISABLED` | Disable Next.js telemetry (set on all Next.js scripts and in Docker)                        | `1`                        |
| `TZ`                      | Timezone for the application                                                                | `Europe/London`            |
| `PWD_ENFORCE`             | Set to `false` to disable password complexity requirements (uppercase, lowercase, numbers). | Enforced (full validation) |
| `PWD_MIN_LEN`             | Minimum password length in characters  (always enforced)                                    | `8`                        |
| `IP_TRUSTED_PROXIES`      | Comma-separated CIDRs of reverse proxies allowed to set `X-Forwarded-For`                   | unset                      |
| `ADMIN_IP_ALLOWLIST_ENABLED` | Override the admin IP allowlist enable flag (`true` / `false`)                           | unset (use Settings)       |
| `ADMIN_IP_ALLOWLIST`      | Comma-separated CIDRs for the admin interface                                               | unset                      |
| `EXTERNAL_API_IP_ALLOWLIST_ENABLED` | Override the external-API allowlist enable flag (`true` / `false`)                | unset (use Settings)       |
| `EXTERNAL_API_IP_ALLOWLIST` | Comma-separated CIDRs for `/api/upload`, `/api/summary`, and `/api/lastbackup*`           | unset                      |
| `DUPLISTATUS_PUBLIC_URL`    | Public base URL of the duplistatus web UI (no trailing slash). When set, overrides Settings â†’ Daily Summary **Public dashboard URL** and Daily Summary emails include `{duplistatus_link}`. When unset, the saved setting is used; if that is also empty, no dashboard link is added. | unset                      |

`NEXT_TELEMETRY_DISABLED=1` is set by the Docker image and by `pnpm build`, `pnpm build-local`, `pnpm start`, `pnpm start-local`, and `pnpm dev`, so Next.js does not collect anonymous CLI telemetry. When using a new development environment or compiling from source, also persist the opt-out in your user config, run `npx next telemetry disable`. 



## Duplicati gateway authentication

Set `DUPLICATI_GATEWAY_PROFILES_FILE` to the absolute path of a deployment-owned, read-only JSON file.
Each profile must bind a stable duplistatus server ID to a unique HTTPS API origin and mount its client
certificate and private key as separate files readable by the application process.

```json
[
  {
    "id": "backup-gateway",
    "serverId": "registered-machine-id",
    "apiUrl": "https://backup-api.example.test",
    "certificateFile": "/run/secrets/backup-client.crt",
    "keyFile": "/run/secrets/backup-client.key"
  }
]
```

The profile file and credential files are deployment configuration. Keep private keys restricted and mount
them read-only. Trust the gateway's issuer using the existing system trust store or `NODE_EXTRA_CA_CERTS`.
The profile contains no Duplicati password or PreAuth token. The administrator selects the profile in Settings
â†’ Servers after the server's stable identity has been registered by a backup report. Each configured origin is unique. The gateway operator decides which upstream routes to authorize.
Collection requires inventory and 999-entry history GETs. System information and server settings support
metadata and automatic setup; the latter uses a PATCH to server settings. The gateway injects its
upstream authentication credential.


## Optional OpenID Connect authentication

OIDC is disabled by default. Mount a deployment-owned JSON configuration and a separate read-only client-secret file, both readable by the application process. Set `DUPLISTATUS_OIDC_CONFIG_FILE` to the absolute configuration path. For example:

```json
{
  "issuer": "https://identity.example.test/oauth2/openid/duplistatus",
  "clientId": "duplistatus",
  "clientSecretFile": "/run/secrets/oidc-client-secret",
  "redirectUri": "https://dashboard.example.test/api/auth/oidc/callback",
  "signingAlgorithm": "ES256",
  "sessionHours": 8
}
```

Register the exact HTTPS callback at the identity provider. Discovery, authorization, token and signing-key endpoints must use verified HTTPS at the issuer origin. Set `NODE_EXTRA_CA_CERTS` before starting the application when using a private CA. The supported signing algorithms are ES256 (default), RS256 and PS256. Sessions default to eight hours; `sessionHours` accepts integers from 1 to 2160.

Administrators enable or disable the configured provider in **Settings** → **Single sign-on**. OIDC sign-in requires an existing application account with an administrator-approved issuer and subject association. Administrators may pre-authorize an exact subject from the trusted identity provider directory for an eligible local account; the first and all subsequent sign-ins verify the signed OIDC claims before issuing an application session. For optional user-initiated association, the user signs in locally, confirms the local password, and proves control of the OIDC identity. An administrator approves the verified request within 15 minutes. At least one local administrator must remain unassociated for recovery. Native password authentication remains available during provider outages. Disabling OIDC revokes OIDC sessions and pending authorization and association requests. See the [single sign-on user guide](../user-guide/settings/user-management-settings.md#single-sign-on) for account association and sign-in instructions.
