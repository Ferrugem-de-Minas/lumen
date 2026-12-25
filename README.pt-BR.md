# Lumen — IDE desktop para Kubernetes (Tauri)

[English](README.md) | **Português**

Um "Lens" reescrito em **Tauri 2 + Rust + React**, com interface nova e **login SSO
(Keycloak / OIDC)** pronto. Binário pequeno, sem Electron, e o acesso ao cluster feito
em Rust com [kube-rs](https://kube.rs).

> **Leve na memória: o Lumen usa cerca de 110 MB de RAM.**
> Sem Electron e sem Chromium embutido: a janela usa o WebKit que o Linux já tem, e o resto roda em Rust.
> Medido no Ubuntu 24.04 depois de cerca de 5 horas aberto, somando todos os processos do app (PSS).

A interface segue o idioma do sistema: português ou inglês.

![Visão geral](docs/screenshots/visao-geral.png)

## O que tem

- **Catálogo de clusters**: lê `$KUBECONFIG`, `~/.kube/config` e arquivos/pastas extras;
  cada contexto vira um card (como no Lens). Apelido, cor, fixar na barra lateral, colar kubeconfig.
- **Login SSO com Keycloak** (detalhes abaixo): login no navegador do sistema, renovação
  automática do token, logout, tela de login opcional ao abrir o app.
- **Plugins exec** do kubeconfig funcionam direto: kubelogin/oidc-login, `aws eks get-token`,
  `gke-gcloud-auth-plugin`, kubelogin do Azure, e `auth-provider: oidc` legado.
  O app lê o PATH do shell de login (como o Lens) e pausa as reconexões depois de 3 falhas
  de autenticação, para um kubelogin não abrir abas em sequência (lógica do Freelens).
- **Programas de login que fazem perguntas** (senha, código de MFA): ligue no cluster, e o Lumen mostra numa janela o
  que o programa perguntar. Sem ninguém olhando, ele nunca pergunta. Ainda não funciona no Windows.
- **Servidor SSH (bastion)** para clusters sem endereço público, nos ajustes do cluster. Usa o `ssh` do computador, com
  o seu `~/.ssh/config`, as chaves e o agent, e reabre o túnel quando ele cai. O kubectl e o Helm do Lumen também
  passam por ele.
- **Recursos**: Workloads, Configuração, Rede, Armazenamento, RBAC e **CRDs** (descobertos
  por discovery), em tabelas com **watch em tempo real**, busca por campo, label, status e regex,
  filtros rápidos por status, menu para mostrar ou esconder colunas, ordenação, seleção em lote (Shift e Ctrl+clique)
  e menu de ações. Seletor de namespaces (um ou vários).
- **Detalhes** em painel lateral: visão geral por tipo (pod, workload, nó, service, configmap,
  secret com revelar/copiar, cronjob, ingress), YAML e eventos.
- **Ações**: editar YAML (com detecção de conflito por `resourceVersion`), criar a partir de YAML
  (server-side apply, vários documentos), excluir, forçar a exclusão de pods presos em Terminating, escalar, reiniciar
  um ou vários rollouts, disparar CronJob,
  suspender/retomar, cordon/uncordon, drain.
- **Dock inferior** com abas: **logs** em streaming (filtro, níveis coloridos, execução anterior,
  baixar log completo), **shell no pod**, **shell no nó** (pod privilegiado com `nsenter`) e
  **terminal local** já apontando para o cluster (o `kubectl` usa o mesmo token do SSO).
- **Logs de um workload inteiro**: todos os pods de um Deployment, StatefulSet, DaemonSet, ReplicaSet ou Job numa lista
  só, por horário, com uma cor para cada pod. Pods novos entram sozinhos, então um redeploy não interrompe a leitura. O
  log de um pod só continua quando o container reinicia e, quando o pod some, oferece seguir o workload.
- **Arquivos de um container**: navegue pelas pastas e copie arquivos ou pastas inteiras nos dois sentidos, com
  andamento. Imagens sem shell (distroless) funcionam por um container temporário, criado só se você aceitar.
- **Port-forward** de pods e services (a cada conexão o pod é escolhido de novo, então sobrevive
  a rollout), com lista dos forwards ativos.
- **Helm**: releases (values, manifest, notas, histórico com rollback, desinstalar, atualizar
  values), repositórios, busca e instalação de charts.
- **Argo CD e Flux** numa página só: Applications, Kustomizations, HelmReleases e origens com o status, a revisão e o
  que deu errado, os problemas primeiro. Dá para sincronizar na hora, remover o que saiu da origem (ele lista o que vai)
  e parar ou retomar a sincronização automática. Só conversa com o cluster, então não pede endereço nem login do Argo CD.
- **Custos**: quanto cada namespace e workload custa por mês, quanto está reservado e sem uso, os discos que nenhum pod
  monta e a parte dos nós que está ociosa. Nada para instalar: usa os requests, o metrics-server e os preços que você
  define para cada cluster. É uma estimativa do que está rodando agora, não a sua fatura.
- **Métricas** pelo metrics-server: visão geral do cluster (uso vs. requests/limits), CPU e
  memória por nó e por pod.
- **Histórico de um Prometheus**: aponte o cluster para o endereço de um Prometheus, Mimir, Thanos ou Grafana Cloud, ou
  para um Service de dentro do cluster, e veja CPU e memória da última hora até 7 dias do cluster, dos nós, workloads e
  pods. Aceita senha, token, cabeçalhos extras (como `X-Scope-OrgID`) e um filtro de labels para servidores divididos.
- **Monitor de pods**: escolha pods, Deployments, StatefulSets ou DaemonSets (**Monitorar** no menu de ações, ou
  **Cluster → Monitor de pods**) e veja status, reinícios, CPU e memória contra os limites num só painel,
  com gráficos interativos de CPU e memória dos últimos 5 minutos a 1 hora (passe o mouse para ler todos os pods num
  momento, clique num pod na legenda para escondê-lo).
  Com o app aberto, em qualquer tela, o Lumen avisa quando um pod monitorado quebra (CrashLoopBackOff, OOMKilled,
  ImagePullBackOff...), reinicia, deixa de ficar pronto, chega perto do limite de memória ou recebe um evento de aviso.
- **Bandeja do sistema**: fechar a janela deixa o Lumen rodando na bandeja, como o Slack ou uma VPN, e os
  port-forwards e avisos dos pods continuam. Clique no ícone (ou em **Abrir o Lumen** no menu dele) para trazer a
  janela de volta, e em **Sair** para fechar de vez. Desligue em **Configurações → Geral**.
- **Várias janelas**: veja clusters ou páginas lado a lado (botão de janela na barra de cima, ou a paleta de comandos).
- **Paleta de comandos** (Ctrl/⌘+K), tema escuro e claro.

## Login SSO com Keycloak

O fluxo é o mesmo do kubelogin, então um cliente do Keycloak que já serve ao kubelogin
funciona sem mudar nada:

1. Authorization Code + **PKCE (S256)** no navegador do sistema.
2. Callback em `http://localhost:8000` (porta configurável). Se o navegador não abrir sozinho,
   o app mostra o link para abrir ou copiar.
3. Troca do código, **validação do id_token** (assinatura pelo JWKS, issuer, audience, nonce).
4. O token vigente vai para um arquivo `0600` usado como `tokenFile` pelo kube-rs, pelo
   terminal e pelo Helm. Um laço renova o token antes de vencer (refresh token, incluindo
   rotação do Keycloak); se a sessão acabou, o app pede login de novo.
5. Logout encerra a sessão no Keycloak (`end_session_endpoint` com o refresh token).

Como ligar um cluster ao SSO:

- **Se o kubeconfig já usa kubelogin**: no card do cluster, clique em **Usar SSO**. O app cria
  o perfil a partir dos argumentos `--oidc-issuer-url`, `--oidc-client-id`, `--oidc-extra-scope`
  e liga o contexto a ele. O kubeconfig não é alterado.
- **Manual**: Configurações → Login SSO → Novo perfil. Issuer `https://HOST/realms/REALM`,
  client id igual ao `--oidc-client-id` do apiserver. Depois, no card do cluster, ⚙ → Autenticação SSO.
- Em Configurações dá para marcar **pedir login ao abrir o app**.

Configuração esperada no Keycloak (cliente usado pelo cluster):

| Campo | Valor |
| --- | --- |
| Client authentication | Off (público) — ou On com client secret no perfil |
| Standard flow | On |
| Valid redirect URIs | `http://localhost:8000` e `http://localhost:8000/*` |
| PKCE (Advanced) | S256 (recomendado) |
| Client scopes | `groups` (mapper Group Membership, `full.path` off) se o RBAC usa grupos |

E no apiserver: `--oidc-issuer-url`, `--oidc-client-id`, `--oidc-username-claim`
(ex.: `preferred_username`), `--oidc-groups-claim=groups` e, se o Keycloak usa CA interna,
`--oidc-ca-file`.

## Uso pelo terminal (MCP)

Enquanto está aberto, o Lumen atende pedidos do [Claude Code](https://claude.com/claude-code) do terminal. Cadastre uma vez:

```bash
claude mcp add --scope user lumen -- lumen mcp
```

No AppImage, troque o segundo `lumen` pelo caminho do arquivo; o botão **Claude** mostra o comando pronto. Depois é
só pedir: "descubra por que os pods do checkout ficam reiniciando".

- Com o app fechado, as ferramentas avisam que é preciso abrir.
- Cobre o app inteiro: clusters, kubeconfigs, recursos, YAML, logs, terminais, port-forward, Helm, métricas, perfis
  de SSO e preferências.
- **Espera a sua confirmação na janela do Lumen:** mudar ou excluir recursos, escalar, drenar nós, rodar comandos em
  pods, copiar arquivos e instalar, voltar ou remover releases do Helm. Ela mostra o cluster e o que muda:
  as linhas que mudam em cada recurso e o que é excluído junto.
- **Valores novos de Secrets e senhas são digitados na janela do app**, nunca na conversa.
- O **Desfazer** vale para os dados do Lumen (kubeconfigs, perfis de SSO, preferências) e, no cluster, para recursos
  editados, réplicas, valores de Secrets, CronJobs suspensos e nós que pararam de receber pods. YAML aplicado,
  exclusões, reinícios, comandos e Helm não são desfeitos.
- O botão **Claude** mostra o que foi feito, com **Desfazer** para o pedido inteiro. O que você mudou depois fica
  como você deixou. O histórico some quando o app fecha.
- O Claude recebe o que pedir. Valores de Secrets, tokens e chaves viram `‹hidden›` antes; um segredo num lugar
  comum, como um log, pode passar.
- A comunicação passa por um soquete local (`$XDG_RUNTIME_DIR/lumen.sock`) que só o seu usuário acessa. Não abre
  porta de rede.

Os nomes das ferramentas e as respostas para o Claude são sempre em inglês. O código está em `src-tauri/src/mcp.rs` e `src/mcp/`; as ferramentas estão descritas em `tools.json`.

## Rodar

Pré-requisitos: Rust estável, Node 20+, e no Linux `libwebkit2gtk-4.1-dev librsvg2-dev
libayatana-appindicator3-dev`. Opcional: `helm` e `kubectl` no PATH.

```bash
npm install
npm run tauri dev        # desenvolvimento
npm run tauri build      # instalador para o sistema atual (.dmg, .msi, .deb/.AppImage)
```

## Versões e atualização automática

Cada push na `master` roda o workflow `.github/workflows/ci.yml`, que testa, compila, assina e
publica uma versão nova para Linux (`.AppImage` e `.deb`) em
[Releases](https://github.com/Ferrugem-de-Minas/lumen/releases). Mudanças só em documentação não
geram versão.

O app instalado procura versão nova ao abrir e a cada 5 minutos, baixa em segundo plano e pergunta
antes de reiniciar. Prefira o **AppImage**: ele se atualiza sem pedir senha. O `.deb` pede a senha
do computador a cada atualização.

O número da versão é o `<maior>.<menor>` do `tauri.conf.json` mais o número da execução do workflow.

## Testes

```bash
npm test                                   # status de pods, formatação (vitest)
cargo test --manifest-path src-tauri/Cargo.toml   # PKCE (RFC 7636), kubelogin, kubeconfig, quantidades
```

**Ponta a ponta com Keycloak real**: `e2e/setup.sh` sobe Keycloak 26 (HTTPS) e um
kube-apiserver 1.33 com OIDC em Docker, cria o realm, o cliente, o grupo e o usuário de teste.
Depois:

```bash
E2E_DIR=.e2e cargo run --manifest-path src-tauri/Cargo.toml --example e2e_keycloak
```

O teste faz, sem interface: importa o perfil de um contexto kubelogin, faz login (preenchendo
o formulário do Keycloak), confere que o apiserver vê `oidc:albert` no grupo `oidc:k8s-admins`,
lista/escala/reinicia deployments, aplica YAML, edita com resourceVersion, dispara CronJob,
faz discovery de CRDs, recebe evento de watch, roda `kubectl` e `helm` com o kubeconfig
temporário, espera o token vencer e confirma o refresh, e por fim o logout.

**Ponta a ponta com um cluster real**: `e2e/cluster.sh` sobe um k3s e um bastion SSH em Docker. O teste segue os logs de
um Deployment durante um redeploy, copia arquivos nos dois sentidos (também numa imagem sem shell), conecta pelo bastion
com chave e com senha, responde a um código de MFA e lê o histórico de um Prometheus.

```bash
./e2e/cluster.sh .e2e-cluster
for part in files access history logs; do
  PATH="$PWD/.e2e-cluster/bin:$PATH" cargo run --manifest-path src-tauri/Cargo.toml --example e2e_cluster -- .e2e-cluster $part
done
```

## Arquitetura

O backend segue o estilo *ports and adapters* (hexagonal), como o Kestrel. Há uma regra só: **as dependências apontam
para dentro**. O domínio não conhece o Tauri, a rede, o disco nem o Kubernetes.

```
 features ──► services / state ──► api ──IPC──► commands (Tauri)
                                                    │
                                                    ▼
                                application (ClusterService, SsoService, HelmService…)
                                     │                          │ usa traits (ports)
                                     ▼                          ▼
                                  domain  ◄───────────  infrastructure
                             (tipos e regras puras)    (kube-rs, OIDC, helm, arquivos, PTY)
```

### Backend: `src-tauri/src`

| Pasta | Papel | Depende de |
| --- | --- | --- |
| `domain/` | Tipos e regras puras: contextos e opções do kubelogin, pausa depois de falhas de login, quando renovar uma sessão SSO, quantidades, recursos, preferências, `AppError`. Tudo testável sem I/O. | nada |
| `application/` | Casos de uso: `ClusterService` (um cliente por contexto, token do SSO, pausa de login), `ContextService` (kubeconfigs), `SsoService` (login, renovação, logout), `ProfileService` (perfis de SSO e seus contextos), `StreamService` (watches e logs), `TerminalService`, `ForwardService`, `HelmService`, `TunnelService` (SSH), `LoginService` e `PromptService` (logins que perguntam), `TransferService` (arquivos) e `HistoryService` (Prometheus). `ports.rs` tem os traits que a infraestrutura implementa. | `domain` |
| `infrastructure/` | Adaptadores: `kube/` (recursos, workloads, métricas, watch, logs, exec, arquivos, port-forward), `oidc/` (discovery, PKCE, callback em localhost, JWKS), `kubeconfig.rs`, `persistence/` (preferências e sessões), `helm_cli.rs`, `pty.rs`, `local_shell.rs`, `ssh_cli.rs`, `credential_plugin.rs`, `prometheus.rs`, `shell_env.rs`. | `domain`, `application::ports` |
| `commands/` | Comandos `#[tauri::command]` finos, sem regra de negócio. `events.rs` implementa o port `EventSink` com eventos do Tauri. | `application` |
| `state.rs` | Raiz de composição: o único lugar que conhece as implementações concretas e as entrega aos serviços. | tudo |

Uma operação nova no cluster entra em `ClusterApi` (em `ports.rs`), é implementada em `infrastructure/kube/` e ganha um
comando.

### Frontend: `src`

| Pasta | Papel |
| --- | --- |
| `api/` | A camada que fala com o backend. As telas nunca chamam `invoke` direto, passam por ela; `types.ts` espelha os tipos do Rust. |
| `state/` | O estado da janela. |
| `services/` | Casos de uso da interface: conectar, login SSO, abas do painel, port-forwards, navegação, listas ao vivo. |
| `features/` | Uma pasta por assunto: `clusters`, `resources`, `helm`, `forwards`, `logs`, `files`, `metrics`, `terminal`, `sso`, `settings` e `shell` (moldura da janela, painel, diálogos). |
| `components/`, `lib/` | Peças reutilizáveis e funções puras. |
| `mcp/` | As ferramentas do terminal. |

Configurações e sessões ficam na pasta de configuração do sistema
(`~/Library/Application Support/dev.lumen.k8s`, `%APPDATA%\dev.lumen.k8s`,
`~/.config/dev.lumen.k8s`), com arquivos de token em `0600`, como o kubelogin faz.

## Origem

Partes do comportamento foram portadas do Lens e do Freelens (MIT); veja
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). "Lens" é marca da Mirantis, por isso o nome
Lumen (troque em `src-tauri/tauri.conf.json`).

## Licença

MIT (veja [LICENSE](LICENSE)). Os avisos do Lens e do Freelens estão em
[THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
