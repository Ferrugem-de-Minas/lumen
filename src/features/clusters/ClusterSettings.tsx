import { tr } from "../../lib/i18n";
import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { FolderOpen, KeyRound } from "lucide-react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { toast, useStore } from "../../state/store";
import { openCluster, saveSettings } from "../../services/clusters";
import { headersText, metricsSource, parseHeaders } from "../../lib/metricsSource";
import { Button, Field, Modal } from "../../components/ui";
import { EMPTY_PROFILE, ProfileEditor } from "../sso/ProfileEditor";
import type { MetricsSource, SsoProfile } from "../../api/types";

const COLORS = ["#6366f1", "#0ea5e9", "#14b8a6", "#22c55e", "#eab308", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#64748b"];

export function ClusterSettings({ id, onClose }: { id: string; onClose: () => void }) {
  const ctx = useStore((s) => s.contexts.find((c) => c.id === id));
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const settings = useStore((s) => s.settings)!;
  const connected = useStore((s) => s.statuses[id]?.status === "connected");
  const [alias, setAlias] = useState(ctx?.alias ?? "");
  const [color, setColor] = useState(ctx?.color ?? "");
  const [profile, setProfile] = useState(ctx?.ssoProfile ?? "");
  const [creating, setCreating] = useState<SsoProfile | null>(null);
  const [asks, setAsks] = useState(settings.promptLogin.includes(id));
  const [ssh, setSsh] = useState(settings.contextSsh[id] ?? { host: "", port: null, identityFile: null });
  const [source, setSource] = useState<MetricsSource>(metricsSource(settings.contextMetrics[id]));
  const [headers, setHeaders] = useState(headersText(source.headers));
  const [testing, setTesting] = useState(false);
  if (!ctx) return null;

  const prometheus = (): MetricsSource => ({ ...source, url: source.url.trim(), headers: parseHeaders(headers) });
  const save = async () => {
    const pathBefore = JSON.stringify([settings.contextSsh[id] ?? null, settings.contextSso[id] ?? null, settings.promptLogin.includes(id)]);
    try {
      const metrics = prometheus();
      const host = ssh.host.trim();
      await saveSettings((s) => {
        if (alias.trim()) s.contextAlias[id] = alias.trim();
        else delete s.contextAlias[id];
        if (color) s.contextColor[id] = color;
        else delete s.contextColor[id];
        if (profile) s.contextSso[id] = profile;
        else delete s.contextSso[id];
        s.promptLogin = s.promptLogin.filter((c) => c !== id);
        if (asks) s.promptLogin.push(id);
        if (host) s.contextSsh[id] = { ...ssh, host };
        else delete s.contextSsh[id];
        if (metrics.url) s.contextMetrics[id] = metrics;
        else delete s.contextMetrics[id];
        const pathAfter = JSON.stringify([s.contextSsh[id] ?? null, s.contextSso[id] ?? null, asks]);
        if (connected && pathBefore !== pathAfter) setTimeout(() => openCluster(id, true));
      });
    } catch (e) {
      return toast("bad", tr("Não consegui salvar", "Couldn't save"), errMessage(e));
    }
    toast("ok", tr("Ajustes salvos", "Settings saved"));
    onClose();
  };
  const test = async () => {
    setTesting(true);
    try {
      const n = await api.metricsCheck(id, prometheus());
      if (n) toast("ok", tr("O Prometheus respondeu com dados deste cluster", "The Prometheus answered with data of this cluster"));
      else toast("warn", tr("O Prometheus respondeu, mas sem dados", "The Prometheus answered, but with no data"), tr("Confira o filtro de labels e se ele coleta o cAdvisor (container_cpu_usage_seconds_total).", "Check the label filter and whether it collects cAdvisor (container_cpu_usage_seconds_total)."));
    } catch (e) {
      toast("bad", tr("O teste falhou", "The test failed"), errMessage(e));
    } finally {
      setTesting(false);
    }
  };
  const pick = async (put: (path: string) => void) => {
    const f = await open({ multiple: false });
    if (typeof f === "string") put(f);
  };
  const text = (k: "username" | "password" | "token", label: string) => (
    <Field label={label}><input className="input" type={k === "username" ? "text" : "password"} autoComplete="off" value={source[k] ?? ""} onChange={(e) => setSource({ ...source, [k]: e.target.value || null })} /></Field>
  );

  return (
    <Modal wide title={tr(`Ajustes · ${ctx.name}`, `Settings · ${ctx.name}`)} onClose={onClose}
      footer={<><div className="spacer" /><Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button><Button variant="primary" onClick={save}>{tr("Salvar", "Save")}</Button></>}>
      <div className="form-grid">
        <Field label={tr("Apelido", "Nickname")}><input className="input" value={alias} placeholder={ctx.name} onChange={(e) => setAlias(e.target.value)} /></Field>
        <Field label={tr("Cor", "Color")}>
          <div className="swatches">
            <button className={`swatch none ${!color ? "on" : ""}`} onClick={() => setColor("")} title={tr("Automática", "Automatic")} />
            {COLORS.map((c) => <button key={c} className={`swatch ${color === c ? "on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} title={c} />)}
          </div>
        </Field>

        <h3>{tr("Login", "Login")}</h3>
        <Field label={tr("Autenticação SSO", "SSO authentication")} hint={tr("Ligado a um perfil, o Lumen envia o token do Keycloak no lugar da credencial do kubeconfig (o kubeconfig não é alterado).", "When linked to a profile, Lumen sends the Keycloak token instead of the kubeconfig credential (the kubeconfig is not changed).")}>
          <div className="row gap6">
            <select className="select grow" value={profile} onChange={(e) => setProfile(e.target.value)}>
              <option value="">{tr("Usar a credencial do kubeconfig", "Use the kubeconfig credential")}</option>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <Button size="sm" icon={<KeyRound size={13} />} onClick={() => setCreating({ ...EMPTY_PROFILE })}>{tr("Novo", "New")}</Button>
          </div>
        </Field>
        {ctx.auth.type === "exec" && !profile && (
          <label className="check"><input type="checkbox" checked={asks} onChange={(e) => setAsks(e.target.checked)} />{tr(" O programa de login do kubeconfig faz perguntas (senha, código de MFA)", " The login program of the kubeconfig asks questions (password, MFA code)")}</label>
        )}

        <h3>{tr("Servidor SSH (bastion)", "SSH server (bastion)")}</h3>
        <div className="small dim">{tr("Para clusters sem endereço público. Usa o ssh do computador, com o seu ~/.ssh/config, as chaves e o agent. O kubectl e o helm do Lumen passam pelo mesmo túnel.", "For clusters without a public address. It uses the ssh of the computer, with your ~/.ssh/config, keys and agent. kubectl and helm in Lumen go through the same tunnel.")}</div>
        <div className="form-row">
          <Field label={tr("Servidor", "Server")}><input className="input mono" value={ssh.host} placeholder="user@bastion.example.com" onChange={(e) => setSsh({ ...ssh, host: e.target.value })} /></Field>
          <Field label={tr("Porta", "Port")}><input className="input" type="number" min={1} max={65535} value={ssh.port ?? ""} placeholder="22" onChange={(e) => setSsh({ ...ssh, port: parseInt(e.target.value) || null })} /></Field>
          <Field label={tr("Chave (opcional)", "Key (optional)")}>
            <div className="row gap6">
              <input className="input mono grow" value={ssh.identityFile ?? ""} placeholder="~/.ssh/id_ed25519" onChange={(e) => setSsh({ ...ssh, identityFile: e.target.value || null })} />
              <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => pick((f) => setSsh((x) => ({ ...x, identityFile: f })))}>{tr("Escolher", "Choose")}</Button>
            </div>
          </Field>
        </div>

        <h3>Prometheus</h3>
        <Field label={tr("Endereço", "Address")} hint={tr("Um endereço (Prometheus, Mimir, Thanos, Grafana Cloud) ou um Service do cluster, como monitoring/prometheus-server:80.", "An address (Prometheus, Mimir, Thanos, Grafana Cloud) or a Service of the cluster, such as monitoring/prometheus-server:80.")}>
          <div className="row gap6">
            <input className="input mono grow" value={source.url} placeholder="https://mimir.example.com/prometheus" onChange={(e) => setSource({ ...source, url: e.target.value })} />
            <Button size="sm" busy={testing} disabled={!source.url.trim()} onClick={test}>{tr("Testar", "Test")}</Button>
          </div>
        </Field>
        {source.url.trim() && (
          <>
            <Field label={tr("Filtro de labels (opcional)", "Label filter (optional)")} hint={tr("Escolhe este cluster num servidor que guarda vários.", "Picks this cluster in a server that keeps several.")}><input className="input mono" value={source.filter} placeholder={'cluster="prod"'} onChange={(e) => setSource({ ...source, filter: e.target.value })} /></Field>
            {/^https?:/.test(source.url.trim()) && (
              <>
                <div className="form-row">
                  {text("username", tr("Usuário", "User name"))}
                  {text("password", tr("Senha", "Password"))}
                  {text("token", tr("Token (no lugar da senha)", "Token (instead of the password)"))}
                </div>
                <Field label={tr("Cabeçalhos (um por linha)", "Headers (one per line)")}><textarea className="input mono" rows={2} value={headers} placeholder="X-Scope-OrgID: team" onChange={(e) => setHeaders(e.target.value)} /></Field>
                <Field label={tr("Certificado da CA (opcional)", "CA certificate (optional)")}>
                  <div className="row gap6">
                    <input className="input mono grow" value={source.caFile ?? ""} onChange={(e) => setSource({ ...source, caFile: e.target.value || null })} />
                    <Button size="sm" icon={<FolderOpen size={13} />} onClick={() => pick((f) => setSource((x) => ({ ...x, caFile: f })))}>{tr("Escolher", "Choose")}</Button>
                  </div>
                </Field>
              </>
            )}
          </>
        )}
        <div className="small dim mono">{ctx.file}</div>
      </div>
      {creating && <ProfileEditor profile={creating} onClose={() => setCreating(null)} onSaved={(p) => setProfile(p.id)} />}
    </Modal>
  );
}
