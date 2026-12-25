import { tr } from "./lib/i18n";
import { useEffect } from "react";
import { PlugZap, ShieldAlert } from "lucide-react";
import { useStore } from "./state/store";
import { bootstrap, openCluster, signInWithPrompt } from "./services/clusters";
import { RESOURCES, genericDef } from "./features/resources/catalog";
import { Hotbar } from "./features/shell/Hotbar";
import { Sidebar } from "./features/shell/Sidebar";
import { Topbar } from "./features/shell/Topbar";
import { Dock } from "./features/shell/Dock";
import { Modals } from "./features/shell/Modals";
import { Toasts } from "./features/shell/Toasts";
import { CommandPalette } from "./features/shell/CommandPalette";
import { LoginGate } from "./features/sso/LoginGate";
import { Button, Empty, Spinner } from "./components/ui";
import { CatalogView } from "./features/clusters/CatalogView";
import { SettingsView } from "./features/settings/SettingsView";
import { OverviewView } from "./features/clusters/OverviewView";
import { ResourceView } from "./features/resources/ResourceView";
import { DetailDrawer } from "./features/resources/DetailDrawer";
import { HelmChartsView, HelmReleasesView } from "./features/helm/HelmViews";
import { GitopsView } from "./features/gitops/GitopsView";
import { CostsView } from "./features/costs/CostsView";
import { PortForwardsView } from "./features/forwards/PortForwardsView";
import { McpHost } from "./mcp/McpHost";
import { MonitorHost } from "./features/monitor/MonitorHost";
import { PodMonitorView } from "./features/monitor/PodMonitorView";
import { PromptModals } from "./features/terminal/PromptModal";
import { isMainWindow } from "./lib/window";
import { ssoLoginForActive } from "./services/sso";

export default function App() {
  const ready = useStore((s) => s.ready);
  const gate = useStore((s) => s.settings?.requireSsoProfile ?? null);
  const gateOk = useStore((s) => (gate ? s.sso[gate]?.loggedIn ?? false : true));
  const showSidebar = useStore((s) => !!s.active && s.view !== "catalog" && s.view !== "settings");
  useEffect(() => {
    bootstrap();
  }, []);
  if (!ready) return <div className="boot"><Spinner /></div>;
  if (gate && !gateOk) return (<><LoginGate profileId={gate} /><Toasts /></>);
  return (
    <div className="app">
      <Hotbar />
      {showSidebar && <Sidebar />}
      <main className="main">
        <Topbar />
        <div className="content">
          <Content />
          <DetailDrawer />
        </div>
        <Dock />
      </main>
      <CommandPalette />
      <Modals />
      <PromptModals />
      {isMainWindow() && <McpHost />}
      <MonitorHost />
      <Toasts />
    </div>
  );
}

function Content() {
  const view = useStore((s) => s.view);
  const active = useStore((s) => s.active);
  const status = useStore((s) => (s.active ? s.statuses[s.active] : undefined));
  const customRef = useStore((s) => s.customRef);
  /** The kubeconfig has a login program, and Lumen still runs it without a terminal. */
  const asks = useStore((s) => {
    const c = s.contexts.find((x) => x.id === s.active);
    return c?.auth.type === "exec" && !c.ssoProfile && !s.settings?.promptLogin.includes(c.id);
  });
  if (view === "catalog" || !active) return view === "settings" ? <SettingsView /> : <CatalogView />;
  if (view === "settings") return <SettingsView />;
  if (!status || status.status === "connecting") {
    return <Empty icon={<Spinner />} title={tr("Conectando ao cluster…", "Connecting to the cluster…")}>{tr("Se o kubeconfig usa kubelogin, o navegador pode abrir para o login.", "If the kubeconfig uses kubelogin, the browser may open for you to log in.")}</Empty>;
  }
  if (status.status !== "connected") {
    const sso = status.status === "sso_login_required";
    return (
      <Empty icon={sso ? <ShieldAlert size={30} /> : <PlugZap size={30} />} title={sso ? tr("Login SSO necessário", "SSO login required") : status.status === "auth_failed" ? tr("Falha de autenticação", "Authentication failed") : status.status === "blocked" ? tr("Reconexão pausada", "Reconnection paused") : tr("Cluster inacessível", "Cluster unreachable")}>
        <p className="mono small">{status.message}</p>
        <div className="row gap6 center">
          {sso && <Button variant="primary" onClick={ssoLoginForActive}>{tr("Entrar com SSO", "Log in with SSO")}</Button>}
          <Button variant={status.status === "auth_failed" ? "primary" : undefined} onClick={() => openCluster(active, true)}>{status.status === "auth_failed" ? tr("Entrar", "Log in") : tr("Tentar de novo", "Try again")}</Button>
          {asks && <Button onClick={() => signInWithPrompt(active)} title={tr("Para programas de login que pedem senha ou código de MFA", "For login programs that ask for a password or an MFA code")}>{tr("Entrar respondendo perguntas", "Log in answering questions")}</Button>}
        </div>
      </Empty>
    );
  }
  switch (view) {
    case "overview":
      return <OverviewView />;
    case "pod-monitor":
      return <PodMonitorView />;
    case "costs":
      return <CostsView />;
    case "gitops":
      return <GitopsView />;
    case "helm-releases":
      return <HelmReleasesView />;
    case "helm-charts":
      return <HelmChartsView />;
    case "port-forwards":
      return <PortForwardsView />;
    case "custom":
      return customRef ? <ResourceView key={`${customRef.group}/${customRef.plural}`} def={genericDef(customRef)} /> : null;
    default:
      return RESOURCES[view] ? <ResourceView key={view} def={RESOURCES[view]} /> : <Empty title={tr("Página não encontrada", "Page not found")} />;
  }
}
