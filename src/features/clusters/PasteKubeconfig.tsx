import { tr } from "../../lib/i18n";
import { useState } from "react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { setState, toast } from "../../state/store";
import { refreshContexts } from "../../services/clusters";
import { Button, Field, Modal } from "../../components/ui";

export function PasteKubeconfig({ onClose }: { onClose: () => void }) {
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
