# Lumen: a desktop IDE for Kubernetes (Tauri)

**English** | [Português](README.pt-BR.md)

A "Lens" rewritten in **Tauri 2 + Rust + React**, with a new interface and **SSO login
(Keycloak / OIDC)** built in. Small binary, no Electron, and cluster access written
in Rust with [kube-rs](https://kube.rs).

> **Light on memory: Lumen uses about 110 MB of RAM.**
> No Electron and no bundled Chromium: the window uses the WebKit that Linux already has, and the rest runs in Rust.
> Measured on Ubuntu 24.04 after about 5 hours open, adding up every process of the app (PSS).

The interface follows the system language: Portuguese or English.

![Overview](docs/screenshots/en/overview.png)

## Features

- **Cluster catalog**: reads `$KUBECONFIG`, `~/.kube/config` and extra files/folders;
  each context becomes a card (as in Lens). Nickname, color, pin to the sidebar, paste a kubeconfig.
- **SSO login with Keycloak** (details below): login in the system browser, automatic
  token renewal, logout, optional login screen when the app opens.
- **Exec plugins** from the kubeconfig work as they are: kubelogin/oidc-login, `aws eks get-token`,
  `gke-gcloud-auth-plugin`, Azure kubelogin, and the legacy `auth-provider: oidc`.
  The app reads the PATH from the login shell (like Lens) and pauses reconnection after 3
  authentication failures, so a kubelogin doesn't keep opening tabs (Freelens logic).
- **Login programs that ask questions** (password, MFA code): turn it on for the cluster and Lumen shows what the
  program asks in a window. While nobody is looking, it never asks. Not available on Windows yet.
- **SSH server (bastion)** for clusters without a public address, in the cluster settings. It uses the `ssh` of the
  computer, with your `~/.ssh/config`, keys and agent, and reopens the tunnel when it drops. kubectl and Helm inside
  Lumen go through it too.
- **Resources**: Workloads, Configuration, Network, Storage, RBAC and **CRDs** (found
  through discovery), in tables with **real-time watch**, search by field, label, status and regex,
  quick status filters, a column menu to show or hide columns, sorting, bulk selection (Shift and Ctrl+click)
  and an actions menu. Namespace selector (one or many).
- **Details** in a side panel: an overview for each type (pod, workload, node, service, configmap,
  secret with reveal/copy, cronjob, ingress), YAML and events.
- **Actions**: edit YAML (with conflict detection through `resourceVersion`), create from YAML
  (server-side apply, multiple documents), delete, force delete pods stuck in Terminating, scale, restart one or
  several rollouts, trigger a CronJob,
  suspend/resume, cordon/uncordon, drain.
- **Bottom dock** with tabs: streaming **logs** (filter, colored levels, previous run,
  full log download), **pod shell**, **node shell** (privileged pod with `nsenter`) and a
  **local terminal** already pointed at the cluster (`kubectl` uses the same SSO token).
- **Logs of a whole workload**: every pod of a Deployment, StatefulSet, DaemonSet, ReplicaSet or Job in one list, by
  time, with a color for each pod. New pods join on their own, so a redeploy doesn't interrupt the reading. The logs of
  a single pod continue when its container restarts and, when the pod is gone, offer to follow the workload.
- **Files of a container**: browse folders and copy files or whole folders in both directions, with progress. Images
  without a shell (distroless) work through a temporary container, added only if you accept.
- **Port-forward** for pods and services (the pod is chosen again on each connection, so it survives
  a rollout), with a list of active forwards.
- **Helm**: releases (values, manifest, notes, history with rollback, uninstall, update
  values), repositories, chart search and installation.
- **Argo CD and Flux** in one page: Applications, Kustomizations, HelmReleases and sources with their status, revision
  and what went wrong, the problems first. Sync now, prune what left the source (it lists what goes) and stop or resume
  the automatic sync. It talks only to the cluster, so it needs no Argo CD address or login.
- **Costs**: how much each namespace and workload costs per month, how much is reserved and not used, disks that no pod
  mounts and the part of the nodes that is idle. Nothing to install: it uses the requests, metrics-server and the prices
  you set for each cluster. It is an estimate from what runs now, not your invoice.
- **Metrics** through metrics-server: cluster overview (usage vs. requests/limits), CPU and
  memory per node and per pod.
- **History from a Prometheus**: point the cluster to a Prometheus, Mimir, Thanos or Grafana Cloud address, or to a
  Service inside the cluster, and see CPU and memory over the last hour to 7 days for the cluster, nodes, workloads and
  pods. Supports password, token, extra headers (such as `X-Scope-OrgID`) and a label filter for shared servers.
- **Pod monitor**: choose pods, Deployments, StatefulSets or DaemonSets (**Monitor** in the actions menu, or
  **Cluster → Pod monitor**) and see their status, restarts, CPU and memory against the limits in one dashboard,
  with interactive charts of CPU and memory over the last 5 minutes to 1 hour (hover to read every pod at a moment,
  click a pod in the legend to hide it).
  While the app is open, on any page, Lumen notifies you when a watched pod breaks (CrashLoopBackOff, OOMKilled,
  ImagePullBackOff...), restarts, stops being ready, gets close to its memory limit or gets a warning event.
- **System tray**: closing the window keeps Lumen running in the tray, like Slack or a VPN, so port-forwards and
  pod notifications keep going. Click the icon (or **Open Lumen** in its menu) to bring the window back, and
  **Quit** to close it for good. Turn it off in **Settings → General**.
- **Several windows**: see clusters or pages side by side (the window button in the top bar, or the command palette).
- **Command palette** (Ctrl/⌘+K), dark and light themes.

## SSO login with Keycloak

The flow is the same as kubelogin's, so a Keycloak client that already serves kubelogin
works without any changes:

1. Authorization Code + **PKCE (S256)** in the system browser.
2. Callback at `http://localhost:8000` (configurable port). If the browser doesn't open by itself,
   the app shows the link to open or copy.
3. Code exchange and **id_token validation** (signature through JWKS, issuer, audience, nonce).
4. The current token goes to a `0600` file used as `tokenFile` by kube-rs, the
   terminal and Helm. A loop renews the token before it expires (refresh token, including
   Keycloak rotation); if the session has ended, the app asks you to log in again.
5. Logout ends the Keycloak session (`end_session_endpoint` with the refresh token).

To connect a cluster to SSO:

- **If the kubeconfig already uses kubelogin**: on the cluster card, click **Use SSO**.
  The app creates the profile from the `--oidc-issuer-url`, `--oidc-client-id` and
  `--oidc-extra-scope` arguments and links the context to it. The kubeconfig is not changed.
- **Manually**: **Settings → SSO login → New profile**.
  Issuer `https://HOST/realms/REALM`, client id equal to the apiserver's `--oidc-client-id`.
  Then, on the cluster card, **⚙ → SSO authentication**.
- In **Settings** you can choose to **ask for login when the app opens**.

Expected Keycloak configuration (the client used by the cluster):

| Field | Value |
| --- | --- |
| Client authentication | Off (public), or On with the client secret in the profile |
| Standard flow | On |
| Valid redirect URIs | `http://localhost:8000` and `http://localhost:8000/*` |
| PKCE (Advanced) | S256 (recommended) |
| Client scopes | `groups` (Group Membership mapper, `full.path` off) if RBAC uses groups |

And on the apiserver: `--oidc-issuer-url`, `--oidc-client-id`, `--oidc-username-claim`
(e.g. `preferred_username`), `--oidc-groups-claim=groups` and, if Keycloak uses an internal CA,
`--oidc-ca-file`.

## Using it from the terminal (MCP)

While it is open, Lumen handles requests from [Claude Code](https://claude.com/claude-code) in the terminal. Register it once:

```bash
claude mcp add --scope user lumen -- lumen mcp
```

With the AppImage, replace the second `lumen` with the path to the file; the **Claude** button shows the ready-made
command. Then just ask: "find out why the checkout pods keep restarting".

- When the app is closed, the tools say that it needs to be opened.
- It covers the whole app: clusters, kubeconfigs, resources, YAML, logs, terminals, port-forward, Helm, metrics, SSO
  profiles and preferences.
- **Waits for your confirmation in the Lumen window:** changing or deleting resources, scaling, draining nodes, running
  commands in pods, copying files, and installing, rolling back or removing Helm releases. It shows the cluster and what
  changes: the lines that change in each resource, and what is deleted along with it.
- **You type new Secret values and passwords in the app window**, never in the conversation.
- **Undo** covers Lumen's own data (kubeconfigs, SSO profiles, preferences) and, in the cluster, edited resources,
  replicas, Secret values, suspended CronJobs and nodes that stopped receiving pods. Applied YAML, deletions, restarts,
  commands and Helm are not undone.
- The **Claude** button shows what was done, with **Undo** for the whole request. What you changed afterwards stays
  as you left it. The history disappears when the app closes.
- Claude receives what it asks for. Values of Secrets, tokens and keys are first replaced by `‹hidden›`; a secret in
  an ordinary place, such as a log, may get through.
- Communication goes through a local socket (`$XDG_RUNTIME_DIR/lumen.sock`) that only your user can access. It
  doesn't open a network port.

The tool names and their replies to Claude are always in English. The code is in `src-tauri/src/mcp.rs` and `src/mcp/`; the tools are described in `tools.json`.

## Running

Requirements: stable Rust, Node 20+, and on Linux `libwebkit2gtk-4.1-dev librsvg2-dev
libayatana-appindicator3-dev`. Optional: `helm` and `kubectl` in the PATH.

```bash
npm install
npm run tauri dev        # development
npm run tauri build      # installer for the current system (.dmg, .msi, .deb/.AppImage)
```

## Versions and automatic updates

Each push to `master` runs the `.github/workflows/ci.yml` workflow, which tests, builds, signs and
publishes a new version for Linux (`.AppImage` and `.deb`) in
[Releases](https://github.com/Ferrugem-de-Minas/lumen/releases). Documentation-only changes don't
produce a version.

The installed app checks for a new version when it opens and every 5 minutes, downloads it in the
background and asks before restarting. Prefer the **AppImage**: it updates without asking for a
password. The `.deb` asks for the computer's password on each update.

The version number is the `<major>.<minor>` from `tauri.conf.json` plus the workflow run number.

## Tests

```bash
npm test                                   # pod status, formatting (vitest)
cargo test --manifest-path src-tauri/Cargo.toml   # PKCE (RFC 7636), kubelogin, kubeconfig, quantities
```

**End to end with a real Keycloak**: `e2e/setup.sh` starts Keycloak 26 (HTTPS) and a
kube-apiserver 1.33 with OIDC in Docker, and creates the realm, client, group and test user.
Then:

```bash
E2E_DIR=.e2e cargo run --manifest-path src-tauri/Cargo.toml --example e2e_keycloak
```

Without an interface, the test imports the profile from a kubelogin context, logs in (filling in
the Keycloak form), checks that the apiserver sees `oidc:albert` in the `oidc:k8s-admins` group,
lists/scales/restarts deployments, applies YAML, edits with resourceVersion, triggers a CronJob,
runs CRD discovery, receives a watch event, runs `kubectl` and `helm` with the temporary
kubeconfig, waits for the token to expire and confirms the refresh, and finally logs out.

**End to end with a real cluster**: `e2e/cluster.sh` starts k3s and an SSH bastion in Docker. The test follows the logs
of a Deployment through a redeploy, copies files both ways (also in an image without a shell), connects through the
bastion with a key and with a password, answers an MFA code and reads the history of a Prometheus.

```bash
./e2e/cluster.sh .e2e-cluster
for part in files access history logs; do
  PATH="$PWD/.e2e-cluster/bin:$PATH" cargo run --manifest-path src-tauri/Cargo.toml --example e2e_cluster -- .e2e-cluster $part
done
```

## Architecture

The backend follows the *ports and adapters* (hexagonal) style, like Kestrel. There is a single rule: **dependencies
point inward**. The domain knows nothing about Tauri, the network, the disk or Kubernetes.

```
 features ──► services / state ──► api ──IPC──► commands (Tauri)
                                                    │
                                                    ▼
                                application (ClusterService, SsoService, HelmService…)
                                     │                          │ uses traits (ports)
                                     ▼                          ▼
                                  domain  ◄───────────  infrastructure
                             (pure types and rules)    (kube-rs, OIDC, helm, files, PTY)
```

### Backend: `src-tauri/src`

| Folder | Role | Depends on |
| --- | --- | --- |
| `domain/` | Pure types and rules: contexts and kubelogin options, pause after login failures, when to renew an SSO session, quantities, resources, settings, `AppError`. All testable without I/O. | nothing |
| `application/` | Use cases: `ClusterService` (one client per context, SSO token, login backoff), `ContextService` (kubeconfigs), `SsoService` (login, renewal, logout), `ProfileService` (SSO profiles and their contexts), `StreamService` (watches and logs), `TerminalService`, `ForwardService`, `HelmService`, `TunnelService` (SSH), `LoginService` and `PromptService` (logins that ask), `TransferService` (files) and `HistoryService` (Prometheus). `ports.rs` holds the traits that the infrastructure implements. | `domain` |
| `infrastructure/` | Adapters: `kube/` (resources, workloads, metrics, watch, logs, exec, files, port-forward), `oidc/` (discovery, PKCE, localhost callback, JWKS), `kubeconfig.rs`, `persistence/` (settings and sessions), `helm_cli.rs`, `pty.rs`, `local_shell.rs`, `ssh_cli.rs`, `credential_plugin.rs`, `prometheus.rs`, `shell_env.rs`. | `domain`, `application::ports` |
| `commands/` | Thin `#[tauri::command]` commands, with no business rules. `events.rs` implements the `EventSink` port with Tauri events. | `application` |
| `state.rs` | Composition root: the only place that knows the concrete implementations and injects them into the services. | everything |

A new operation on the cluster enters `ClusterApi` (in `ports.rs`), is implemented in `infrastructure/kube/` and gets a
command.

### Frontend: `src`

| Folder | Role |
| --- | --- |
| `api/` | The layer that talks to the backend. Screens never call `invoke` directly: they go through it; `types.ts` mirrors the Rust types. |
| `state/` | The store with the state of the window. |
| `services/` | Interface use cases: connecting, SSO login, dock tabs, port-forwards, navigation, live lists. |
| `features/` | One folder per subject: `clusters`, `resources`, `helm`, `forwards`, `logs`, `files`, `metrics`, `terminal`, `sso`, `settings` and `shell` (window frame, dock, dialogs). |
| `components/`, `lib/` | Reusable pieces and pure functions. |
| `mcp/` | The terminal tools. |

Settings and sessions are stored in the system's configuration folder
(`~/Library/Application Support/dev.lumen.k8s`, `%APPDATA%\dev.lumen.k8s`,
`~/.config/dev.lumen.k8s`), with token files set to `0600`, as kubelogin does.

## Origin

Parts of the behavior were ported from Lens and Freelens (MIT); see
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). "Lens" is a Mirantis trademark, hence the name
Lumen (change it in `src-tauri/tauri.conf.json`).

## License

MIT (see [LICENSE](LICENSE)). The Lens and Freelens notices are in
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
