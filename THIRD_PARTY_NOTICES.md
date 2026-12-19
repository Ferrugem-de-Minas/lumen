# Avisos de terceiros

O Lumen reimplementa em Rust/TypeScript comportamentos do Lens e do Freelens.
Nenhum arquivo foi copiado literalmente; a lógica abaixo foi portada (adaptada)
e os avisos de copyright e de licença dos projetos originais são mantidos aqui,
como a licença MIT exige.

## Lógica portada

| Onde no Lumen | Origem | O que foi portado |
| --- | --- | --- |
| `src-tauri/src/shell_env.rs` | lensapp/lens (`shell-env`) | Ler o ambiente do shell de login para achar plugins exec (kubelogin, aws, gcloud) quando o app é aberto pelo Dock/menu |
| `src-tauri/src/cluster.rs` | freelens `cluster-connection.injectable.ts` | Backoff de autenticação de plugins exec (para após 3 falhas; espera 1 e 5 min) e mensagem de timeout de login interativo |
| `src-tauri/src/kubeconfig.rs` | freelens `kube-helpers.ts` (`validateKubeConfig`) | Validação de contexto/cluster/usuário e um "cluster" por contexto de cada arquivo |
| `src-tauri/src/terminal.rs` | freelens `node-shell-session.ts`, lens `pod-shell` | Shell em nó via pod privilegiado com `nsenter` (inclui Bottlerocket) e o comando `sh -c "clear; (bash \|\| ash \|\| sh)"` |
| `src-tauri/src/metrics.rs`, `src/lib/format.ts` | lens `cpuUnitsToNumber`, `unitsToBytes` | Conversão de quantidades do Kubernetes |
| `src/lib/status.ts` | lens `pod.store` / `getStatusMessage` | Ordem das regras do status do pod (Init:*, CrashLoopBackOff, Terminating…) |

## Lens

```
The MIT License (MIT)

Copyright (c) 2024 Mirantis, Inc.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## Freelens (e OpenLens)

```
MIT License

Copyright (c) 2024-2026 Freelens Authors.

Copyright (c) 2022 OpenLens Authors.

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

"Lens" é marca da Mirantis. Por isso o app se chama Lumen; o nome pode ser
trocado em `src-tauri/tauri.conf.json` (`productName`).
