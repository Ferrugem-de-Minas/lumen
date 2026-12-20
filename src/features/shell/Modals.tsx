import { tr } from "../../lib/i18n";
import { useState } from "react";
import { errMessage } from "../../api/gateway";
import { setState, toast, useStore } from "../../state/store";
import { Button, Modal } from "../../components/ui";
import { ScaleModal } from "../resources/ScaleModal";
import { ForwardModal } from "../forwards/ForwardModal";
import { PasteKubeconfig } from "../clusters/PasteKubeconfig";
import { ClusterSettings } from "../clusters/ClusterSettings";
import { SsoLoginModal, SsoPanel } from "../sso/SsoModals";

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
