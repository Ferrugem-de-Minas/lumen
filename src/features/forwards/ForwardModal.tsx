import { tr } from "../../lib/i18n";
import { useState } from "react";
import { startForward } from "../../services/forwards";
import { Button, Field, Modal } from "../../components/ui";

export function ForwardModal({ ctx, namespace, kind, name, ports, onClose }: any) {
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
