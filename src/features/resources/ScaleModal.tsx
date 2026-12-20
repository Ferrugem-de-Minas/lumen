import { tr } from "../../lib/i18n";
import { useState } from "react";
import { api } from "../../api";
import { errMessage } from "../../api/gateway";
import { toast } from "../../state/store";
import { Button, Modal } from "../../components/ui";

export function ScaleModal({ ctx, ref, obj, onClose }: any) {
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
