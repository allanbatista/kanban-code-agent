# Kanban Code Agent — Guia de Uso

Sistema de orquestração multi-agent com interface web kanban.

## Desenvolvimento com Docker Compose

Com Docker e Compose 2.24 ou superior, execute na raiz do checkout.

```bash
docker compose up --build --detach --wait
curl --fail http://127.0.0.1:35000/health
```

Abra `http://127.0.0.1:35000`, clique em **Nova task**, preencha **Mensagem** e escolha **Criar**. O cartão aparece no Inbox como pendente. O quadro e essa operação funcionam com as configurações locais incluídas. Para executar um agente, configure o provedor em **Settings → Providers**.

A composição publica HTTP e PostgreSQL em `127.0.0.1`. As portas padrão são `35000` e `5432`. Para escolher outras, defina `SWARM_PORT` e `POSTGRES_PORT` no shell ou em um `.env` opcional. O endereço do quadro usa o valor de `SWARM_PORT`.

O volume `postgres-data` guarda o banco e `runtime-data` guarda o ambiente de trabalho dos agentes. Para encerrar e retomar com os mesmos dados, use o mesmo projeto do Compose em ambos os comandos.

```bash
docker compose down
docker compose up --detach --wait
```

Para conferir a criação da tarefa no PostgreSQL, abra o cliente SQL da composição e consulte o histórico.

```bash
docker compose exec postgres psql -U kanban -d kanban
```

```sql
SELECT seq, event_id, record->>'taskId' AS task_id
FROM swarm_events
WHERE record->>'type' = 'TASK_CREATED'
ORDER BY seq;
```

Um banco novo abre com o quadro vazio e as configurações padrão. Os arquivos das instalações anteriores permanecem no diretório de origem.

## Instalação para execução no host

Use Node.js 24, pnpm 10 e PostgreSQL 17 ou superior. No checkout, instale as dependências, compile a aplicação e inicie o banco da composição para usar a CLI no host.

```bash
pnpm install --frozen-lockfile
pnpm --dir web install --frozen-lockfile
pnpm build
docker compose up --detach --wait postgres
export SWARM_DATABASE_URL="postgresql://kanban:kanban@$(docker compose port postgres 5432)/kanban"
```

Se o servidor da composição já estiver ativo, use `docker compose stop kanban` antes de executar a CLI do host para a mesma instalação. Para usar outro PostgreSQL, defina a URI de conexão em `SWARM_DATABASE_URL` ou em `database_url` no `swarm.yml`. A variável de ambiente tem prioridade sobre o arquivo.

## Testes no GitHub Actions

O workflow **Testes** verifica o backend com PostgreSQL, a interface e o fluxo do quadro em Chrome Headless Shell. Ele roda em push na `master` e nos PRs prontos quando são abertos, reabertos, promovidos a prontos ou recebem novos commits. O título da execução identifica o evento e o SHA testado. Cada execução cria seu próprio ambiente de banco.

## Modos de Execução

### Modo Servidor (API + UI)

Na raiz do checkout, inicie a API HTTP, o WebSocket e a interface web.

```bash
pnpm start:server
```

Acesse `http://127.0.0.1:35000` para a interface web na porta padrão.

Variáveis de ambiente (servidor):
- `SWARM_PORT` — porta do servidor (default: 35000)
- `SWARM_HOST` — host de bind (default: `::`, dual-stack IPv4/IPv6)
- `SWARM_DATABASE_URL` — conexão ao PostgreSQL do estado durável
- `SWARM_DATA_DIR` — diretório local de execução dos agentes, Git e autenticação nativa (padrão `~/.kca`)
- `SWARM_LOG_LEVEL` — nível de log (default: `info`)
- `SWARM_RUN_TIMEOUT_MS` — timeout por run (default: 300000)
- `SWARM_MAX_CONCURRENT_RUNS` — limite de runs simultâneas (default: 4)
- `SWARM_ISOLATION` — `inproc` ou `docker` (default: `inproc`; `docker` roda o worker em container — ver "Isolamento Docker")
- `SWARM_AUTH_TOKEN` — opcional; quando setado, ativa bearer-token auth em toda a API

Governança / retries (opcionais):
- `SWARM_MAX_TASK_RETRIES` — tentativas por task antes de `FAILED` (default: 3)
- `SWARM_MAX_TECHNICAL_RETRIES` — retries técnicos de run (default: 2)
- `SWARM_RETRY_BASE_DELAY_MS` — base do backoff de retry (default: 2000)
- `SWARM_MAX_TOTAL_COST` — teto de custo agregado (default: sem limite)
- `SWARM_EVALUATION_GATE` — `1` liga o gate de avaliação (QA obrigatório no Manager root)

Isolamento Docker (só quando `SWARM_ISOLATION=docker`):
- `SWARM_WORKER_IMAGE` — imagem base do worker (default: `node:24-slim`)
- `SWARM_WORKER_MEMORY_MAX` — valor de `-m` (memória) do container (ex.: `2g`)
- `SWARM_WORKER_CPU_QUOTA` — mapeado para `--cpus` do container (ex.: `200%` → `2`)
- `SWARM_WORKER_HOLD_MS` — debug; mantém o container `kca-*` vivo por N ms após o run
- `SWARM_WORKER_BUNDLE_DIR` — diretório do worker bundle (node + codex + `worker.mjs`) montado read-only em `/kca/bin`; gerado por `pnpm build:worker` (ver "Isolamento Docker")

Agents / Codex (opcionais):
- `SWARM_CODEX_BIN` — binário do `codex app-server` (default: `codex`; em Docker, o codex do bundle montado)
- `SWARM_CODEX_MODEL` — modelo único usado pelo agent Codex (default: `gpt-5-codex`; o alias fast/balanced/deep é ignorado para Codex)
- `CODEX_HOME` — diretório nativo de login e configuração que o servidor fornece ao processo do Codex. No host fica em `<SWARM_DATA_DIR>/.swarm/auth/codex/`.
- `DEEPSEEK_API_KEY` — key do provider deepseek do Pi (settings tem prioridade, com fallback para esta envvar)

Credenciais Git:
- `CREDENTIALS_DIRECTORY` ou `SWARM_GIT_TOKEN` — token Git usado via `GIT_ASKPASS`, sem gravar o token em `.swarm`

Os comandos `server` e `run` mantêm um escritor exclusivo por schema no banco. O segundo processo encerra com erro se tentar assumir a mesma instalação. Após o término do primeiro, o sucessor recupera os eventos confirmados. Instalações independentes podem usar bancos ou schemas distintos.

### Modo Runner (CLI)

Envie uma tarefa pela CLI. Quando o agente conclui o trabalho e a tarefa precisa de aprovação, a CLI registra `TASK_REVIEW`. Depois que ela encerrar, inicie `pnpm start:server` apontando para a mesma instalação. O cartão na coluna **Revisão** exibe o resultado no chat e permite aprovar a entrega.

```bash
pnpm start:run "Título da task"
```

Opcões:
- `--model <alias>` — modelo: `fast`, `balanced`, `deep`
- `--effort <level>` — esforço: `off`, `minimal`, `low`, `medium`, `high`, `xhigh`
- `--attach <path>` — anexar arquivo (pode repetir)
- `--simulate-restart` — simular crash e recuperação

### Modo Dev (TSX)

```bash
pnpm dev server
pnpm dev run "Título da task"
```

## Agents (Pi e Codex)

Duas implementações de agent rodam em paralelo em tasks diferentes:

- `pi` — Pi SDK (`@earendil-works/pi-coding-agent`), agent padrão.
- `codex` — `codex app-server` (JSON-RPC 2.0 sobre stdio), com decisão
  estruturada nativa via `outputSchema`.

Seleção:

- **Default global** — Settings → Providers → "Agent default" (`Pi`|`Codex`),
  persistido no PostgreSQL e usado por tasks que não
  especificam agent.
- **Override por task** — o dialog "Nova Tarefa" tem um seletor de `Agent`;
  a task carrega `runtimeConfig.agent` e faz round-trip em snapshot/replay.
- **Herança** — subtask criada via `create_subtask` herda o agent do pai.

Ambos os agents recebem prompts idênticos (o Codex reusa a montagem de prompts
do Pi) e as mesmas tools do Master (`post_message`, `create_subtask`,
`ask_human`, etc.).

## Auth do Codex (login único)

O Codex usa um `CODEX_HOME` **compartilhado** em `<dataDir>/.swarm/auth/codex/`
(dir 0700, `auth.json` 0600). Login é feito uma vez pela UI e reutilizado por
todos os runs, inclusive em containers (que montam o mesmo diretório de auth).

Settings → Providers → bloco **Codex**:

- **API key** — cola a key (`codex login --with-api-key`); a key só transita por
  stdin, nunca por argv/log. Rota: `POST /api/settings/codex/login`
  `{method:'apiKey', apiKey}`.
- **Device code** — inicia o fluxo device-code (`account/login/start` do
  app-server) e exibe URL + código. Rota:
  `POST /api/settings/codex/login` `{method:'deviceCode'}`.
- **Status** — badge "conectado/não conectado" via
  `GET /api/settings/codex/status` (`account/read`; nunca inclui tokens).
- **Logout** — `POST /api/settings/codex/logout` remove o `auth.json`
  compartilhado.

O login/refresh é serializado no Master (concorrentes recebem `409`); os
workers apenas montam o auth e nunca iniciam login.

## Isolamento Docker

`SWARM_ISOLATION=docker` **substitui** o antigo modo systemd. O worker roda em
um container efêmero com nome próprio por instalação e run.

- **Mounts** — o diretório operacional da instalação em `/kca/data` e no caminho absoluto do host exigido pelo Git, a aplicação em `/kca/app` e o bundle do worker em `/kca/bin`. O worker recebe o `CODEX_HOME` nativo em `/kca/codex-home`.
- **Limites** — `-m <SWARM_WORKER_MEMORY_MAX>`, `--cpus` (de
  `SWARM_WORKER_CPU_QUOTA`, ex.: `200%` → `2`), `--stop-timeout 5`.
- **Tradução de paths** — os paths de socket/CODEX_HOME passados ao worker são
  os **do container**; o supervisor traduz host↔container.
- **Segredos** — provider keys e token Git vão por `--env-file` (0600), nunca
  no argv. Rodapé sem acesso ao resto do host.
- **Cancel/cleanup** — cancel = `docker stop`; `--rm` remove ao sair.
- **Worker bundle** — rode `pnpm build:worker` para gerar `dist-worker/`
  (`worker.mjs` + `mcp-bridge.mjs` + binários `node` e `codex` montáveis). O
  bundle é single-file (esbuild) e roda em qualquer imagem glibc (devcontainers
  padrão são Debian). Aponte `SWARM_WORKER_BUNDLE_DIR` para esse diretório.

O Compose de desenvolvimento executa os agentes em `inproc` por padrão. Para usar o worker Docker, execute o servidor no host com o Docker e o bundle do worker disponíveis.

## Devcontainer por projeto

Um projeto pode declarar `devcontainerPath` (ex.:
`.devcontainer/devcontainer.json` no repo do projeto). Nesse caso a imagem do
run é construída com `devcontainer build` (`@devcontainers/cli`), com as
features aplicadas, e cacheada por hash do `devcontainer.json` + Dockerfile
(tag `kca-devc-<slug>-<hash>`). Sem devcontainer, o run usa a imagem worker
padrão (`SWARM_WORKER_IMAGE`).

Limitações deste corte:

- `dockerComposeFile` no devcontainer → **erro claro** (não suportado; o run é
  nosso `docker run`).
- `runArgs` e lifecycle hooks do devcontainer → **ignorados**.

Editável na UI em Projects (campo "Devcontainer"); path é validado contra
traversal (`../`, absoluto, `C:`).

## Interface Web

Rotas:
| Rota | Descrição |
|------|-----------|
| `/` | Kanban Board com colunas por status |
| `/projects` | Grid de projetos |
| `/projects/:id` | Detalhe do projeto |
| `/settings` | Configurações (aparência, providers, avançado) |

URL state: `?task=<id>&tab=<chat|prompt|workflow>`

## API REST

A API HTTP usa `http://127.0.0.1:35000` por padrão no host e no Compose local.

### Tasks
```
GET    /api/tasks              Listar tasks
GET    /api/tasks/:taskId      Detalhe da task
POST   /api/tasks              Criar task
PATCH  /api/tasks/:taskId      Atualizar task
POST   /api/tasks/:taskId/approve  Aprovar task em REVIEW
POST   /api/tasks/:taskId/reject   Rejeitar REVIEW com feedback
POST   /api/tasks/:taskId/retry    Reexecutar task finalizada/REVIEW
DELETE /api/tasks/:taskId      Cancelar task
```

Tasks aceitam `projectIds` para vincular 0, 1 ou N projetos. Tasks vinculadas a
projeto com `gitUrl` recebem o checkout em `<SWARM_DATA_DIR>/.swarm-runtime/<installationId>/tasks/<taskId>/workspace/<slug>/`.

### Agents
```
GET    /api/agents             Listar agents
GET    /api/agents/:name       Detalhe do agent
PATCH  /api/agents/:name       Atualizar config
```

### Projects
```
GET    /api/projects           Listar projetos
POST   /api/projects           Criar projeto
GET    /api/projects/:id       Detalhe do projeto
PATCH  /api/projects/:id       Atualizar projeto
DELETE /api/projects/:id       Remover projeto
```

Projeto usa `slug`, `gitUrl`, `defaultBranch` e `autoMerge`. `autoMerge=false`
para em `REVIEW`. Quando todos os projetos Git permitem `autoMerge`, o sistema publica o candidato automaticamente.

Leia `metadata.reviewCandidate` e `metadata.reviewId` em `GET /api/tasks/:taskId`.
O mapa contém o SHA integrado de cada projeto. O identificador distingue revisões
quando o mesmo conteúdo voltou à avaliação ou o repositório ou a branch de destino mudou.
O cliente pode enviar os dados da revisão exibida assim:

```js
const { reviewCandidate: candidate, reviewId } = task.metadata;
const approval = JSON.stringify({ candidate, reviewId }); // POST /api/tasks/:taskId/approve
const move = JSON.stringify({ status: 'COMPLETED', candidate, reviewId }); // PATCH /api/tasks/:taskId
```

Um HTTP 409 pede que o cliente releia o cartão antes de aprovar. Um avanço
incompatível na branch de destino ou um cartão antigo sem revisões registradas
exige nova avaliação. As tarefas sem Git continuam aceitando aprovação sem corpo.
Após uma falha de publicação em parte dos projetos, a aprovação da mesma revisão
pode ser repetida. O próximo preparo Git do projeto migra o mirror local
automaticamente, preservando os branches dos worktrees.

### Settings
```
GET    /api/settings           Ver configurações
PATCH  /api/settings           Atualizar configurações
```

### Events (SSE)
```
GET    /api/events             Stream global de eventos
GET    /api/events/:taskId     Stream filtrado por task
```

### WebSocket
```
ws://127.0.0.1:35000/ws
```

Mensagens:
- Client → Server: `{ "type": "subscribe", "taskId": "..." }`
- Server → Client: `{ "type": "event", "event": {...} }`
- Server → Client: `{ "type": "state", "tasks": [...] }`

## Estrutura de Dados

O PostgreSQL guarda os eventos de tarefas e projetos, a projeção do quadro, o histórico de chat e runs, as configurações, o contexto de retomada e os bytes de anexos e artefatos. Os agentes recebem cópias dos arquivos em `.kanban/<taskId>/` dentro do diretório do run. Mirrors e checkouts Git ficam sob `<SWARM_DATA_DIR>/.swarm-runtime/<installationId>/`. O arquivo `auth.json` de login do Codex permanece no `CODEX_HOME` nativo.

## Configuração via Arquivo

Crie `swarm.yml` na raiz do projeto:

```yaml
port: 35000
database_url: postgresql://kanban:kanban@127.0.0.1:5432/kanban
logLevel: info
runTimeoutMs: 300000
maxConcurrentRuns: 4
isolation: inproc
models:
  fast:
    provider: deepseek
    modelId: deepseek-v4-flash
  balanced:
    provider: deepseek
    modelId: deepseek-v4-flash
  deep:
    provider: deepseek
    modelId: deepseek-v4-pro
```

Variáveis de ambiente têm prioridade sobre o arquivo.
