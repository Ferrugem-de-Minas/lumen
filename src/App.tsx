import { tr } from "./lib/i18n";
import { useEffect } from "react";
import { PlugZap, ShieldAlert } from "lucide-react";
import { useStore } from "./store";
import { bootstrap, openCluster } from "./actions";
import { RESOURCES, genericDef } from "./catalog";
import { Hotbar } from "./components/Hotbar";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { Dock } from "./components/Dock";
import { Modals } from "./components/Modals";
import { Toasts } from "./components/Toasts";
import { CommandPalette } from "./components/CommandPalette";
import { LoginGate } from "./components/LoginGate";
import { Button, Empty, Spinner } from "./components/ui";
import { CatalogView } from "./views/CatalogView";
import { SettingsView } from "./views/SettingsView";
import { OverviewView } from "./views/OverviewView";
import { ResourceView } from "./views/ResourceView";
import { DetailDrawer } from "./views/DetailDrawer";
import { HelmChartsView, HelmReleasesView } from "./views/HelmViews";
import { PortForwardsView } from "./views/PortForwardsView";
import { McpHost } from "./mcp/McpHost";
import { ssoLoginForActive } from "./views/helpers";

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
      <McpHost />
      <Toasts />
    </div>
  );
}

function Content() {
  const view = useStore((s) => s.view);
  const active = useStore((s) => s.active);
  const status = useStore((s) => (s.active ? s.statuses[s.active] : undefined));
  const customRef = useStore((s) => s.customRef);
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
          <Button onClick={() => openCluster(active, true)}>{tr("Tentar de novo", "Try again")}</Button>
        </div>
      </Empty>
    );
  }
  switch (view) {
    case "overview":
      return <OverviewView />;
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
