import { tr } from "../../lib/i18n";
import { useEffect, useRef } from "react";
import { api, termChannel } from "../../api";
import { contextLabel, useStore } from "../../state/store";
import { isMainWindow } from "../../lib/window";
import type { PromptMsg } from "../../api/types";
import { Button, Modal } from "../../components/ui";
import { b64ToBytes, createXterm } from "./xterm";

/** What a login program asks while connecting: password, MFA code, key of the SSH server. */
export function PromptModals() {
  const active = useStore((s) => s.active);
  // In the window that shows the cluster; the main one gets those of clusters it isn't showing.
  const p = useStore((s) => s.prompts.find((x) => x.context === active || isMainWindow()));
  return p ? <PromptModal key={p.id} p={p} /> : null;
}

function PromptModal({ p }: { p: PromptMsg }) {
  const host = useRef<HTMLDivElement>(null);
  const cluster = useStore((s) => contextLabel(s.contexts.find((c) => c.id === p.context)));
  const fontSize = useStore((s) => s.settings?.terminalFontSize ?? 13);
  const theme = useStore((s) => s.settings?.theme ?? "dark");
  useEffect(() => {
    const { term, fit } = createXterm(host.current!, fontSize, theme);
    const off = termChannel.on(p.id, (m) => term.write(b64ToBytes(m.data)));
    const d1 = term.onData((d) => void api.termWrite(p.id, d).catch(() => {}));
    const d2 = term.onResize(({ cols, rows }) => void api.termResize(p.id, cols, rows));
    const ro = new ResizeObserver(() => fit.fit());
    ro.observe(host.current!);
    term.focus();
    return () => {
      ro.disconnect();
      off();
      d1.dispose();
      d2.dispose();
      term.dispose();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // Closing the program makes the backend say that the question is over.
  const cancel = () => api.termClose(p.id);
  return (
    <Modal wide title={p.kind === "ssh" ? tr(`SSH até ${p.title}`, `SSH to ${p.title}`) : tr(`Login em ${cluster}`, `Log in to ${cluster}`)} onClose={cancel}
      footer={<><div className="spacer" /><Button variant="ghost" onClick={cancel}>{tr("Cancelar", "Cancel")}</Button></>}>
      <div className="small dim">
        {p.kind === "ssh"
          ? tr(`Para chegar a ${cluster}, o ssh precisa de uma resposta. O que você digitar vai direto para ele.`, `To reach ${cluster}, ssh needs an answer. What you type goes straight to it.`)
          : tr(`O programa de login deste cluster (${p.title}) precisa de uma resposta. O que você digitar vai direto para ele.`, `The login program of this cluster (${p.title}) needs an answer. What you type goes straight to it.`)}
      </div>
      <div className="prompt-term"><div className="term-host" ref={host} /></div>
    </Modal>
  );
}
