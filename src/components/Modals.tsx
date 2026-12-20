import { tr } from "../lib/i18n";
import { useState } from "react";
import { KeyRound, LogIn, LogOut, ShieldCheck } from "lucide-react";
import { api, errMessage } from "../api";
import { getState, setState, toast, useStore } from "../store";
import { openCluster, refreshContexts, saveSettings, ssoLogin, startForward } from "../actions";
import { shortTime } from "../lib/format";
import { Badge, Button, Field, Modal, Spinner } from "./ui";
import { EMPTY_PROFILE, ProfileEditor } from "../views/SettingsView";
import { LoginLink } from "./LoginLink";
import type { SsoProfile } from "../types";

const COLORS = ["#6366f1", "#0ea5e9", "#14b8a6", "#22c55e", "#eab308", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#64748b"];

export function Modals() {
  const modal = useStore((s) => s.modal);
  if (!modal) return null;
  const close = () => setState({ modal: null });
  switch (modal.kind) {
    case "confirm":
      return <ConfirmModal {...modal.payload} onClose={close} />;
    case "scale":
      return <ScaleModal {...modal.payload} onClose={close} />;
    case "forward":
      return <ForwardModal {...modal.payload} onClose={close} />;
    case "paste-kubeconfig":
      return <PasteKubeconfig onClose={close} />;
    case "cluster-settings":
      return <ClusterSettings id={modal.payload.id} onClose={close} />;
    case "sso-login":
      return <SsoLoginModal {...modal.payload} onClose={close} />;
    case "sso-panel":
      return <SsoPanel onClose={close} />;
    default:
      return null;
  }
}

function ConfirmModal({ title, body, onConfirm, danger, confirmLabel, onClose }: any) {
  const [busy, setBusy] = useState(false);
  return (
    <Modal title={title} onClose={onClose}
      footer={<>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button>
        <Button variant={danger ? "danger" : "primary"} busy={busy} onClick={async () => {
          setBusy(true);
          try {
            await onConfirm();
            onClose();
          } catch (e) {
            toast("bad", tr("Falhou", "Failed"), errMessage(e));
            setBusy(false);
          }
        }}>{confirmLabel ?? tr("Confirmar", "Confirm")}</Button>
      </>}>
      <div className="small">{body}</div>
    </Modal>
  );
}

function ScaleModal({ ctx, ref, obj, onClose }: any) {
  const [n, setN] = useState<number>(obj.spec?.replicas ?? 1);
  return (
    <Modal title={tr(`Escalar ${obj.kind} ${obj.metadata.name}`, `Scale ${obj.kind} ${obj.metadata.name}`)} onClose={onClose}
      footer={<>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button>
        <Button variant="primary" onClick={async () => {
          try {
            await api.scale(ctx, ref, obj.metadata.namespace, obj.metadata.name, n);
            toast("ok", tr(`${obj.metadata.name} com ${n} réplicas`, `${obj.metadata.name} with ${n} replicas`));
            onClose();
          } catch (e) {
            toast("bad", tr("Não consegui escalar", "Couldn't scale"), errMessage(e));
          }
        }}>{tr("Aplicar", "Apply")}</Button>
      </>}>
      <div className="scale">
        <button className="scale-btn" onClick={() => setN(Math.max(0, n - 1))}>−</button>
        <input className="scale-num" type="number" min={0} value={n} onChange={(e) => setN(Math.max(0, parseInt(e.target.value) || 0))} />
        <button className="scale-btn" onClick={() => setN(n + 1)}>+</button>
      </div>
      <input type="range" min={0} max={Math.max(10, n * 2)} value={n} onChange={(e) => setN(parseInt(e.target.value))} className="range" />
      <div className="small dim">{tr("Atual: ", "Current: ")}{obj.spec?.replicas ?? 0}{tr(" · prontos: ", " · ready: ")}{obj.status?.readyReplicas ?? 0}</div>
    </Modal>
  );
}

function ForwardModal({ ctx, namespace, kind, name, ports, onClose }: any) {
  const [port, setPort] = useState<number>(ports[0]);
  const [local, setLocal] = useState<string>("");
  return (
    <Modal title={`Port-forward ${kind}/${name}`} onClose={onClose}
      footer={<>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button>
        <Button variant="primary" onClick={async () => { const f = await startForward(ctx, namespace, kind, name, port, local ? parseInt(local) : undefined); if (f) onClose(); }}>{tr("Iniciar", "Start")}</Button>
      </>}>
      <div className="form-grid">
        <Field label={tr("Porta remota", "Remote port")}>
          <select className="select" value={port} onChange={(e) => setPort(parseInt(e.target.value))}>
            {ports.map((p: number) => <option key={p} value={p}>{p}</option>)}
          </select>
        </Field>
        <Field label={tr("Porta local", "Local port")} hint={tr("Vazio escolhe uma porta livre", "Leave empty to choose a free port")}><input className="input mono" value={local} onChange={(e) => setLocal(e.target.value.replace(/\D/g, ""))} placeholder="auto" /></Field>
      </div>
    </Modal>
  );
}

function PasteKubeconfig({ onClose }: { onClose: () => void }) {
  const [name, setName] = useState("meu-cluster");
  const [yaml, setYaml] = useState("");
  return (
    <Modal wide title={tr("Colar kubeconfig", "Paste kubeconfig")} onClose={onClose}
      footer={<>
        <div className="spacer" />
        <Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button>
        <Button variant="primary" disabled={!yaml.trim()} onClick={async () => {
          try {
            setState({ settings: await api.kubeconfigAddText(name, yaml) });
            await refreshContexts();
            toast("ok", tr("Kubeconfig adicionado", "Kubeconfig added"));
            onClose();
          } catch (e) {
            toast("bad", tr("Kubeconfig inválido", "Invalid kubeconfig"), errMessage(e));
          }
        }}>{tr("Adicionar", "Add")}</Button>
      </>}>
      <Field label={tr("Nome do arquivo", "File name")}><input className="input mono" value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={tr("Conteúdo", "Contents")} hint={tr("Fica salvo na pasta de configuração do Lumen com permissão 0600.", "Saved in Lumen's configuration folder with 0600 permission.")}>
        <textarea className="input mono code-area" rows={14} value={yaml} onChange={(e) => setYaml(e.target.value)} placeholder="apiVersion: v1&#10;kind: Config&#10;..." />
      </Field>
    </Modal>
  );
}

function ClusterSettings({ id, onClose }: { id: string; onClose: () => void }) {
  const ctx = useStore((s) => s.contexts.find((c) => c.id === id));
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const [alias, setAlias] = useState(ctx?.alias ?? "");
  const [color, setColor] = useState(ctx?.color ?? "");
  const [profile, setProfile] = useState(ctx?.ssoProfile ?? "");
  const [creating, setCreating] = useState<SsoProfile | null>(null);
  if (!ctx) return null;
  const save = async () => {
    await saveSettings((s) => {
      if (alias.trim()) s.contextAlias[id] = alias.trim();
      else delete s.contextAlias[id];
      if (color) s.contextColor[id] = color;
      else delete s.contextColor[id];
      if (profile) s.contextSso[id] = profile;
      else delete s.contextSso[id];
    });
    toast("ok", tr("Ajustes salvos", "Settings saved"));
    onClose();
  };
  return (
    <Modal title={tr(`Ajustes · ${ctx.name}`, `Settings · ${ctx.name}`)} onClose={onClose}
      footer={<><div className="spacer" /><Button variant="ghost" onClick={onClose}>{tr("Cancelar", "Cancel")}</Button><Button variant="primary" onClick={save}>{tr("Salvar", "Save")}</Button></>}>
      <div className="form-grid">
        <Field label={tr("Apelido", "Nickname")}><input className="input" value={alias} placeholder={ctx.name} onChange={(e) => setAlias(e.target.value)} /></Field>
        <Field label={tr("Cor", "Color")}>
          <div className="swatches">
            <button className={`swatch none ${!color ? "on" : ""}`} onClick={() => setColor("")} title={tr("Automática", "Automatic")} />
            {COLORS.map((c) => <button key={c} className={`swatch ${color === c ? "on" : ""}`} style={{ background: c }} onClick={() => setColor(c)} title={c} />)}
          </div>
        </Field>
        <Field label={tr("Autenticação SSO", "SSO authentication")} hint={tr("Ligado a um perfil, o Lumen envia o token do Keycloak no lugar da credencial do kubeconfig (o kubeconfig não é alterado).", "When linked to a profile, Lumen sends the Keycloak token instead of the kubeconfig credential (the kubeconfig is not changed).")}>
          <div className="row gap6">
            <select className="select grow" value={profile} onChange={(e) => setProfile(e.target.value)}>
              <option value="">{tr("Usar a credencial do kubeconfig", "Use the kubeconfig credential")}</option>
              {profiles.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
            <Button size="sm" icon={<KeyRound size={13} />} onClick={() => setCreating({ ...EMPTY_PROFILE })}>{tr("Novo", "New")}</Button>
          </div>
        </Field>
        <div className="small dim mono">{ctx.file}</div>
      </div>
      {creating && <ProfileEditor profile={creating} onClose={() => setCreating(null)} onSaved={(p) => setProfile(p.id)} />}
    </Modal>
  );
}

function SsoLoginModal({ profileId, contextId, onClose }: { profileId: string; contextId?: string; onClose: () => void }) {
  const profile = useStore((s) => s.settings?.ssoProfiles.find((p) => p.id === profileId));
  const st = useStore((s) => s.sso[profileId]);
  return (
    <Modal title={tr("Sessão SSO necessária", "SSO session required")} onClose={() => { if (st?.loggingIn) api.ssoCancel(profileId); onClose(); }}
      footer={<>
        <div className="spacer" />
        {st?.loggingIn ? (
          <Button onClick={() => api.ssoCancel(profileId)} icon={<Spinner small />}>{tr("Cancelar", "Cancel")}</Button>
        ) : (
          <Button variant="primary" icon={<LogIn size={14} />} onClick={async () => {
            if (await ssoLogin(profileId)) {
              onClose();
              const id = contextId ?? getState().active;
              if (id) openCluster(id, true);
            }
          }}>{tr("Entrar com ", "Log in with ")}{profile?.name ?? "SSO"}</Button>
        )}
      </>}>
      <div className="sso-modal">
        <ShieldCheck size={34} className="accent-text" />
        <p>{tr("Este cluster usa o login ", "This cluster uses the login ")}<strong>{profile?.name}</strong>{tr(". Sua sessão não existe ou expirou.", ". Your session doesn't exist or has expired.")}</p>
        <p className="small dim">{tr("O navegador vai abrir na página do Keycloak. Depois do login, volte para o Lumen.", "The browser will open the Keycloak page. After logging in, come back to Lumen.")}</p>
        {st?.loggingIn && <p className="small">{tr("Aguardando o retorno do navegador…", "Waiting for the browser…")}</p>}
        <LoginLink st={st} />
        {st?.error && !st.loggingIn && <p className="small bad-text">{st.error}</p>}
      </div>
    </Modal>
  );
}

function SsoPanel({ onClose }: { onClose: () => void }) {
  const profiles = useStore((s) => s.settings?.ssoProfiles ?? []);
  const sso = useStore((s) => s.sso);
  return (
    <Modal title={tr("Contas SSO", "SSO accounts")} onClose={onClose} footer={<><div className="spacer" /><Button variant="ghost" onClick={() => { setState({ view: "settings", modal: null }); }}>{tr("Gerenciar perfis", "Manage profiles")}</Button></>}>
      <div className="stack">
        {profiles.map((p) => {
          const st = sso[p.id];
          return (
            <div key={p.id} className="profile-card compact">
              <div className="row">
                <div className="avatar sm">{(st?.user?.name ?? p.name).slice(0, 1).toUpperCase()}</div>
                <div>
                  <div className="strong">{st?.user?.name ?? st?.user?.preferred_username ?? p.name}</div>
                  <div className="small dim">{st?.user?.email ?? p.issuerUrl}</div>
                </div>
                <div className="spacer" />
                {st?.loggedIn ? <Badge tone="ok">{tr("ativo até ", "active until ")}{shortTime(st.expiresAt)}</Badge> : <Badge tone="muted">{tr("sem sessão", "no session")}</Badge>}
              </div>
              <div className="row gap6">
                {st?.loggingIn ? <Button size="sm" onClick={() => api.ssoCancel(p.id)}>{tr("Cancelar", "Cancel")}</Button>
                  : st?.loggedIn ? <Button size="sm" icon={<LogOut size={13} />} onClick={() => api.ssoLogout(p.id)}>{tr("Sair", "Log out")}</Button>
                    : <Button size="sm" variant="primary" icon={<LogIn size={13} />} onClick={() => ssoLogin(p.id)}>{tr("Entrar", "Log in")}</Button>}
              </div>
            </div>
          );
        })}
      </div>
    </Modal>
  );
}
