import { tr } from "../../lib/i18n";
import { useState } from "react";
import { KeyRound } from "lucide-react";
import { toast, useStore } from "../../state/store";
import { saveSettings } from "../../services/clusters";
import { Button, Field, Modal } from "../../components/ui";
import { EMPTY_PROFILE, ProfileEditor } from "../sso/ProfileEditor";
import type { SsoProfile } from "../../api/types";

const COLORS = ["#6366f1", "#0ea5e9", "#14b8a6", "#22c55e", "#eab308", "#f97316", "#ef4444", "#ec4899", "#a855f7", "#64748b"];

export function ClusterSettings({ id, onClose }: { id: string; onClose: () => void }) {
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
