import { tr } from "../../lib/i18n";
import { ExternalLink, Network, Square } from "lucide-react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useStore } from "../../state/store";
import { stopForward } from "../../services/forwards";
import { Button, Empty } from "../../components/ui";

export function PortForwardsView() {
  const ctx = useStore((s) => s.active);
  const forwards = useStore((s) => s.forwards.filter((f) => f.context === ctx));
  return (
    <div className="view scroll">
      <div className="view-head"><div><h1>Port forwards</h1><div className="sub">{forwards.length}{tr(" ativos neste cluster", " active in this cluster")}</div></div></div>
      {!forwards.length && (
        <Empty icon={<Network size={28} />} title={tr("Nenhum port-forward ativo", "No active port-forwards")}>
          {tr("Abra um pelos detalhes de um Service ou de um Pod (clique numa porta).", "Open one from the details of a Service or Pod (click a port).")}
        </Empty>
      )}
      <div className="stack">
        {forwards.map((f) => (
          <div key={f.id} className="pf-card">
            <Network size={16} />
            <div>
              <div className="strong">{f.kind}/{f.name}:{f.remotePort}</div>
              <div className="small dim">{f.namespace} · <span className="mono">{f.url}</span></div>
            </div>
            <div className="spacer" />
            <Button size="sm" icon={<ExternalLink size={13} />} onClick={() => openUrl(f.url)}>{tr("Abrir", "Open")}</Button>
            <Button size="sm" variant="danger" icon={<Square size={12} />} onClick={() => stopForward(f.id)}>{tr("Parar", "Stop")}</Button>
          </div>
        ))}
      </div>
    </div>
  );
}
