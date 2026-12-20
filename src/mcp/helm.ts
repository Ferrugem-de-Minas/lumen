import { api } from "../api";
import { tr } from "../lib/i18n";
import { contextLabel } from "../state/store";
import { HIDDEN, type Args, type Handler } from "./bridge";
import { clusterOf, diff, hideYaml, replaceParts } from "./cluster";
import { rollbackPreview } from "./preview";

const releaseOf = async (ctx: string, a: Args) => (await api.helmList(ctx, a.namespace)).find((r) => r.name === a.release);

export const helmTools: Record<string, Handler> = {
  list_releases: async (a) =>
    (await api.helmList(clusterOf(a.cluster).id, a.namespace)).map((r) => `${r.namespace}/${r.name} ${r.chart} app ${r.app_version} revision ${r.revision} ${r.status} ${String(r.updated).slice(0, 19)}`).join("\n") || "There are no Helm releases.",

  view_release: async (a) => {
    const { id } = clusterOf(a.cluster);
    switch (a.show ?? "values") {
      case "manifest":
        // O manifesto traz os Secrets inteiros: os valores saem.
        return (await api.helmManifest(id, a.namespace, a.release))
          .split(/^---$/m)
          .map((doc) => (/^kind: *Secret *$/m.test(doc) ? doc.replace(/^(\s+[\w.-]+: *)(?!\s*$).+$/gm, (l, k) => (/^\s+(name|namespace|helm\.sh\/chart|app[\w./-]*): */.test(l) ? l : `${k}${HIDDEN}`)) : hideYaml(doc)))
          .join("---");
      case "history":
        return (await api.helmHistory(id, a.namespace, a.release)).map((h) => `#${h.revision} ${h.status} ${h.chart} ${String(h.updated).slice(0, 19)} ${h.description}`).join("\n");
      case "notes":
        return hideYaml((await api.helmStatus(id, a.namespace, a.release))?.info?.notes ?? "") || "this release has no notes";
      default:
        return hideYaml(await api.helmValues(id, a.namespace, a.release, a.show === "all_values"));
    }
  },

  install_chart: async (a, call) => {
    const c = clusterOf(a.cluster);
    if (a.values !== undefined && a.value_changes) throw new Error('use "values" or "value_changes", not both');
    if (a.values?.includes(HIDDEN)) throw new Error(`the values have "${HIDDEN}", which is where the app hid a secret; use "value_changes"`);
    const old = await releaseOf(c.id, a);
    if (!old && !a.chart) throw new Error('a new release needs "chart"');
    if (!old && a.value_changes) throw new Error('"value_changes" only works with a release that exists');
    const raw = old ? await api.helmValues(c.id, a.namespace, a.release, false) : "";
    const current = raw.trim() === "null" ? "" : raw;
    const values = a.values ?? (a.value_changes ? replaceParts(current, a.value_changes) : current);
    const chart = a.chart ?? (await api.helmStatus(c.id, a.namespace, a.release))?.chart?.metadata?.name ?? "";
    await call.confirm(
      old ? tr(`Atualizar a release "${a.release}"?`, `Upgrade the release "${a.release}"?`) : tr(`Instalar "${chart}" como "${a.release}"?`, `Install "${chart}" as "${a.release}"?`),
      [
        `${contextLabel(c)} · ${a.namespace}`,
        `${chart} ${a.version ?? tr("(versão mais recente)", "(latest version)")}`,
        values === current ? (old ? tr("Com os mesmos values.", "With the same values.") : tr("Com os values padrão.", "With the default values.")) : old ? diff(current, values) : values,
      ],
      old ? tr("Atualizar", "Upgrade") : tr("Instalar", "Install"),
    );
    await api.helmUpgradeInstall(c.id, { namespace: a.namespace, release: a.release, chart, version: a.version, values, createNamespace: true });
    call.done(old ? tr(`Release "${a.release}" atualizada`, `Release "${a.release}" upgraded`) : tr(`Release "${a.release}" instalada`, `Release "${a.release}" installed`));
    const now = await releaseOf(c.id, a);
    return `${old ? "upgraded" : "installed"}: ${now?.chart ?? chart} revision ${now?.revision ?? "?"} ${now?.status ?? ""}`;
  },

  rollback_release: async (a, call) => {
    const c = clusterOf(a.cluster);
    const history = await api.helmHistory(c.id, a.namespace, a.release);
    const to = history.find((h) => Number(h.revision) === a.revision);
    if (!to) throw new Error(`revision not found; there is: ${history.map((h) => h.revision).join(", ")}`);
    await call.confirm(tr(`Voltar "${a.release}" para a revisão ${a.revision}?`, `Return "${a.release}" to revision ${a.revision}?`), [`${contextLabel(c)} · ${a.namespace}`, `${to.chart} · ${to.description}`, await rollbackPreview(c.id, a.namespace, a.release, a.revision)], tr("Voltar", "Roll back"));
    await api.helmRollback(c.id, a.namespace, a.release, a.revision);
    call.done(tr(`"${a.release}" voltou para a revisão ${a.revision}`, `"${a.release}" returned to revision ${a.revision}`));
    return `returned to revision ${a.revision}`;
  },

  uninstall_release: async (a, call) => {
    const c = clusterOf(a.cluster);
    const r = await releaseOf(c.id, a);
    if (!r) throw new Error("release not found; see list_releases");
    await call.confirm(tr(`Desinstalar "${a.release}"?`, `Uninstall "${a.release}"?`), [`${contextLabel(c)} · ${a.namespace}`, r.chart, tr("Remove todos os recursos da release.", "Removes all the resources of the release.")], tr("Desinstalar", "Uninstall"));
    await api.helmUninstall(c.id, a.namespace, a.release);
    call.done(tr(`"${a.release}" desinstalada`, `"${a.release}" uninstalled`));
    return "uninstalled";
  },

  list_chart_repos: async (a) => (await api.helmRepos(clusterOf(a.cluster).id)).map((r) => `${r.name} ${r.url}`).join("\n") || "There are no repositories.",

  add_chart_repo: async (a, call) => {
    const c = clusterOf(a.cluster);
    await call.confirm(tr("Adicionar este repositório de charts?", "Add this chart repository?"), [`${a.name} · ${a.url}`], tr("Adicionar", "Add"));
    await api.helmRepoAdd(c.id, a.name, a.url);
    call.done(tr(`Repositório "${a.name}" adicionado`, `Repository "${a.name}" added`));
    return `added ${a.name}`;
  },

  search_charts: async (a) =>
    (await api.helmSearch(clusterOf(a.cluster).id, a.query ?? "")).slice(0, 50).map((c) => `${c.name} ${c.version} (app ${c.app_version}) ${c.description}`).join("\n") || "No charts found. Add the repository with add_chart_repo.",

  view_chart_values: async (a) => api.helmShowValues(clusterOf(a.cluster).id, a.chart, a.version),
};
