# Persistência do Kanban Code Agent em PostgreSQL — Arquitetura

Status: ready
Spec: ./spec.md
Created: 2026-12-09 23:47 UTC
Updated: 2026-12-09 23:56 UTC
Review: approved
Review method: independent
Review evidence: Candidato 0b6904f670e9e331dfb4488ef91d90962125a94d6b43d339c6fad1a05062248a, aprovado em 2026-12-09 23:56 UTC. Parecer independente confirmou R1–R12 após o ajuste de substituição transacional do artefato pelo mesmo nome. JEV gen-dec-1796860542-M3jv8zRC2FoUXQqWlxmP (typesafe/jev-1.13-20260917, custo USD 0.000821856, faixa favorável ≥0,90 e desfavorável ≤0,10): contrato=0.55, fronteiras=0.78, durabilidade=0.88, falhas=0.85, credenciais=0.88, minimalismo=0.82, operacao=0.91. Entrada e resposta em /tmp/codex-evidence-cN0NYT/review/arch-0b6904f670e9-{request,response}.json.

## Applicability

O armazenamento é usado por dois processos de entrada, pelo orquestrador, pelos agentes e pela API. PostgreSQL 17 substitui os arquivos que guardam dados do produto. A especificação aprovada define a instalação vazia, os testes em PR pronto e em `master` e a composição local, em C1–C3. [R1–R12, D1–D14]

## Architecture Ledger

Fontes de código na revisão `de1c9a2`. As referências de sonda abaixo apontam para o diretório de evidências da tarefa `/tmp/codex-evidence-cN0NYT`.

| ID | Fonte | Observação confirmada | Consequência |
| --- | --- | --- | --- |
| A1 | `src/application/orquestrator.ts` e `src/application/task-history.ts`. Sondas `dados/diagnostico.txt`, `dados/sonda-node-postgres.txt` e `dados/sonda-sigkill.txt` | Cerca de 70 pontos registram mutações síncronas. Com `pg` 8.23.1 e `synckit` 0.12.3 o mesmo backend PostgreSQL conservou o lock e gravou JSONB e os bytes `00ff420a` visíveis a outra conexão. A recusa devolveu SQLSTATE e zero novas linhas. O sucessor adquiriu o lock após SIGKILL. | Preservar a ordem entre persistência, retorno e difusão, com um cliente por escritor. |
| A2 | `src/domain/task.ts`, `src/application/orquestrator.ts` e `dados/graphify-snapshot.txt` | `Task.serialize()` omite chat. O snapshot, os deltas de `TaskHistory` e os IDs processados dos grupos participam da retomada. | Incluir o chat no checkpoint e aplicar os deltas por sequência confirmada. |
| A3 | `src/infrastructure/persistence/project-file-store.ts`, `src/cli/orquestrator-factory.ts`, `src/infrastructure/api/{http-server.ts,routes/settings.ts}` | O cadastro também aparece em `PROJECT_*`. A fábrica e a API abrem Settings separadamente. O supervisor recebe as chaves no arranque. | Projetar projetos pelo histórico e ligar Settings à API e à resolução de credenciais de cada run. |
| A4 | `runtime/base-verificada/resumo.json`, `src/application/orquestrator.ts`, `src/infrastructure/process/worker-supervisor.ts` | A CLI produziu `TASK_REVIEW`. A referência do anexo resultou em `ENOENT` no cwd do worker e os bytes eram legíveis na raiz legada. Sockets e contêineres usam nomes derivados de task/run. A criação de artefato escreve o arquivo antes da consulta de duplicidade. | Materializar referências no cwd, isolar nomes por instalação e comparar os bytes quando o nome do artefato já existe. |
| A5 | `transicao/legado-completo.json`, `src/infrastructure/security/{codex-home,credentials}.ts` | A base produziu uma família com chat, anexo, artefato e marcadores em workspace/mirror com IDs que voltarão a existir. Codex usa um home nativo e Git usa checkout e credenciais externos. | Separar os caminhos operacionais da instalação PostgreSQL e preservar o diretório anterior. |
| A6 | `ci/diagnostico.md`, `docker-compose.yml`, `Dockerfile`, `package.json`, `web/package.json` | A imagem serve a UI e cadastra tarefa pendente sem provedor. O Compose exige `.env` e só declara a aplicação. A base tem duas suítes Vitest e teste de navegador. | Usar a imagem e as suítes existentes, Postgres no Compose e um serviço independente de testes no Actions. |

## Approach (ADR-lite)

Uma conexão PostgreSQL de longa duração serializa as gravações de cada instalação. O módulo de persistência usa o driver `pg` numa thread Node e `synckit` para devolver ao chamado síncrono o resultado do banco. A biblioteca de ponte reaproveita a thread pelo caminho do módulo. Cada abertura recebe um identificador privado e um novo `pg.Client`, inclusive quando há dois orquestradores no mesmo processo. SQL, erros do driver e transações ficam no adaptador. [R1, R3, R4, A1]

A alternativa de propagar `await` pelo orquestrador exige serializar também cancelamentos, callbacks de ferramentas, agendamento e leituras intermediárias. Executar um processo por consulta perderia o lock de sessão e pagaria uma conexão por escrita. A ponte mantém a fronteira síncrona existente ao custo de bloquear o event loop principal durante cada chamada. Na sonda local, 40 leituras de `SELECT 1` tiveram mediana de 0,13 ms e p95 de 0,28 ms. O tempo real de commit inclui rede e gravação no banco. [R3, R4, A1]

O histórico representa tarefas e projetos. Um checkpoint acelera a reconstrução das projeções. Conteúdo binário, continuidade e Settings têm leitores próprios e ficam em tabelas pequenas em número. Uma tabela por tipo de evento, outra cópia de chat ou um segundo cadastro de projetos exigiriam conciliação em cada mutação. A interface pública já oferece todos os fluxos da especificação. [R2, R3, R5–R8, D3–D8, A2–A4]

## Component Boundaries

| Pacote ou módulo | Localização dos arquivos | Responsabilidade | Interface e direção da dependência | Base |
| --- | --- | --- | --- | --- |
| Persistência PostgreSQL | `src/infrastructure/persistence/postgres-database.ts`, `postgres-session.ts`, `event-store.ts`, `snapshot-store.ts`, `task-store.ts`, `settings-store.ts` | `PostgresDatabase` abre a sessão, expõe `installationId`, `query`, `transaction` e `close`. A thread em `postgres-session.ts` mantém o cliente e confirma transações. `TaskStore` concentra bytes e continuidade. | A fábrica constrói os quatro stores com a mesma instância de `PostgresDatabase`. O adaptador resolve a thread em `src` com tsx e em `dist` compilado. | R1–R7, D2, A1–A3 |
| Domínio e aplicação | `src/domain/{task,events,project}.ts`, `src/application/{orquestrator,task-history,prompt-builder}.ts` | Reusar as regras de nome, slug, datas e branch do projeto em funções puras. O orquestrador prepara comandos, projeta tarefas e projetos, aplica regras de espera e emite resultados confirmados. | `OrquestratorDeps` recebe os stores e o workspace. O domínio depende só de tipos e regras de domínio. As rotas passam pelo orquestrador para mutações do quadro. | R2–R6, R8, D3–D5, A2, A3 |
| Workspace e execução | `src/infrastructure/filesystem/{sandbox,task-workspace}.ts`, `src/infrastructure/{git,process,security}/`, `src/application/{pi-client,codex-client}.ts` | `TaskWorkspace` é o único responsável por resolver caminhos e materializar bytes para o agente. `GitRepo` executa operações Git. O supervisor monta recursos e inicia o worker. | O orquestrador lê conteúdo via `TaskStore` e passa as referências e bytes ao workspace. Pi/Codex recebem paths usáveis. Os runners recebem as opções do run, sem abrir o banco. | R4, R7, R9, R10, D7, D10, A4, A5 |
| Inicialização e API | `src/infrastructure/config.ts`, `src/cli/{orquestrator-factory,server,runner,pi-runner}.ts`, `src/infrastructure/api/` | Resolver configuração, conectar, reidratar e só então abrir a porta ou começar a CLI. Devolver projeções, downloads, erros e streams nos formatos atuais. | A fábrica injeta a instância de Settings utilizada pelas rotas e pelos resolvedores de runtime. `server` e `run` encerram a sessão também em falha. | R1, R4, R6–R9, D2, D6–D8 |
| Testes, CI e desenvolvimento | `src/__tests__/_helpers/`, suítes existentes em `src/__tests__/` e `web/`, `.github/workflows/tests.yml`, `docker-compose.yml`, `.env.example`, `docs/usage/` | Fixtures criam schema por caso no PostgreSQL de testes. A API e a CLI de uma mesma prova recebem a mesma URL/schema. Compose sobe o serviço local. CI roda as suítes. | Os três consumidores usam `SWARM_DATABASE_URL`. Os testes de processo abrem escritores de produção e consultam o resultado com uma segunda conexão. | R1–R12, C2, C3, A1, A6 |

## Data Model

As relações abaixo ficam no mesmo schema. O bootstrap abre sessão, seleciona o schema e adquire o lock antes da criação transacional das tabelas e da linha de instalação. O schema padrão é `public`. O harness pode preparar um schema privado e selecioná-lo pelo `search_path` da conexão. Todas as consultas usam esse mesmo schema. [R1, R4, R10–R12, A1, A5]

| Relação | Chave e dados | Invariante e consumidor |
| --- | --- | --- |
| `swarm_installation` | Linha única, `installation_id uuid` e `schema_version integer` | O UUID é gravado uma vez por instalação no schema. O bootstrap valida a versão e expõe esse UUID como `PostgresDatabase.installationId`. Um banco novo começa com o histórico de domínio vazio. |
| `swarm_events` | `seq bigint PRIMARY KEY` positivo, `event_id text NOT NULL UNIQUE`, `record jsonb NOT NULL` | `record` contém o `EventRecord` completo, inclusive `seq`, `eventId`, `type`, timestamp, IDs, mensagens, payload e `taskChange` quando aplicáveis. Constraints conferem a identidade e a sequência contra as colunas e protegem a criação única da tarefa. `EventStore` exige sequência crescente e inteira segura e lê por `ORDER BY seq`. O banco recusa UPDATE, DELETE e TRUNCATE. |
| `swarm_snapshot` | Linha única, `last_seq bigint`, `state jsonb` | O cursor identifica o último evento confirmado incorporado. `state` contém tarefas ativas serializadas **com chat explícito**, IDs das raízes, projetos e contadores. É possível substituir o checkpoint e reconstruir a projeção pelo histórico. |
| `swarm_files` | `PRIMARY KEY(task_id,kind,name)`, `UNIQUE(task_id,path)`, `original_name`, `path`, `media_type`, `content bytea NOT NULL` | `kind` é `attachment` ou `artifact`. Para anexo, `name=<uuid>_<basename>` e `original_name` dá o nome de apresentação. Para artefato, `name` é o nome público exato. A referência contém o caminho relativo e o histórico conserva a descrição do artefato. O tamanho é `octet_length(content)`, inclusive zero. Arquivar preserva todas as linhas da família. |
| `swarm_continuity` | `task_id text PRIMARY KEY`, `scope jsonb`, `progress jsonb`, `environment jsonb` | Checklist e progresso usam listas ordenadas e vazias por padrão. O ambiente é opcional. O consumidor recebe `ScopeSpecItem[]`, `ProgressLogEntry[]` e `EnvResume` ou `null`. |
| `swarm_settings` | Linha única, `settings jsonb` com os campos de `Settings` | Na ausência da linha, usar `DEFAULT_SETTINGS`. Ao salvar, persistir o documento validado e mesclado. O papel de aplicação autorizado acessa a tabela. Respostas mascaram as chaves. |

O histórico completo mantém `TASK_CREATED`, `SUBTASK_CREATED`, deltas de runs, vínculos, métricas, grupos e mensagens. Os eventos `PROJECT_CREATED/UPDATED` carregam o cadastro completo e `PROJECT_DELETED` o slug. A transação de exclusão inclui os `TASK_PROJECT_LINKED` dos vínculos que ela remove. Os dados da família arquivada continuam consultáveis por ID no histórico e nas tabelas de conteúdo e continuidade. O filtro de ativos usa `TASK_ARCHIVED.payload.archivedTaskIds`. [R2, R3, R5, R7, D3–D5, A2–A4]

## Contract Design

**Composição dos stores.** `EventStore.append(records, effects?)` aceita um `EventRecord` ou lista ordenada e `TaskEffect[]` da mesma operação. Cada efeito tem tipo `file`, `scope`, `progress` ou `environment`. O retorno síncrono confirma o COMMIT em conjunto. `recover()` devolve os registros em ordem. `SnapshotStore.saveSnapshot(tasks, rootTaskIds, nextSeq, projects?, eventCount?)` salva o checkpoint e `loadSnapshot()` retorna `SnapshotData` ou `null`. `TaskStore.readArtifact(taskId, name)`, `hasFile(taskId, path)` e `listFiles(taskId)` servem download, verificação de entrega e materialização. `loadScopeSpec`, `loadProgressLog` e `loadEnvResume` abastecem o run. `saveScopeSpec`, `appendProgressLog` e `saveEnvResume` confirmam gravações independentes. Alterações relacionadas a um evento entram como efeitos de `append`. `SettingsStore.load/save/getAgent/getApiKey` atendem à rota e aos runners. Erros do banco propagam a etapa e o SQLSTATE seguros. [R1–R8, A1–A4]

**Configuração e exclusividade.** `SWARM_DATABASE_URL` tem precedência sobre `database_url` em `swarm.yml` ou `databaseUrl` no JSON. Ausência em ambas ou falha na URL escolhida encerra o comando antes de aceitar trabalho. Cada sessão usa `pg_try_advisory_lock(chave_da_aplicação, oid_do_schema::int)` e conserva o mesmo backend até `shutdown`. O PostgreSQL separa os locks por banco. Falha de aquisição fecha o segundo cliente sem iniciar DDL, replay ou workers. O UUID persistido por instalação no schema identifica o diretório operacional. Trocar senha ou alias da conexão conserva o diretório. Instalações independentes que usam o mesmo `SWARM_DATA_DIR` têm nomes distintos. [R1, R4, R10, D2, D9, A1, A5]

**Leitura e atualização pública.** As rotas de tarefas, chat, artefatos, projetos, relatórios, Settings, WS e SSE mantêm payloads, filtros e estados HTTP existentes. Detalhe/chat leem a projeção confirmada. A lista de artefatos vem da tarefa, GET de conteúdo exige tarefa ativa e a chave exata na tabela, PUT atualiza os bytes e os metadados na mesma transação do evento. Ficam preservados o limite de upload, o tratamento dos nomes, os tipos de mídia permitidos e `Content-Disposition` da rota. `getEventsSince(n, taskId?)` percorre eventos públicos confirmados com `seq > n` na ordem. O filtro seleciona `event.taskId === taskId || event.parentId === taskId`. A passagem do replay ao stream ao vivo usa o mesmo cursor e os mesmos eventos para evitar duplicações e lacunas. [R2, R5, R7, R8, D4, D7, D8]

**Recriação de artefato.** Para a mesma tarefa e nome, `create_artifact` compara os bytes recebidos com os persistidos. Bytes idênticos devolvem a entrada existente e preservam a sequência de eventos. Se os bytes diferirem, a mesma transação substitui o conteúdo, atualiza `sizeBytes` e registra `TASK_UPDATED` com o caminho e o novo tamanho. Após o commit, o worker ativo e os clientes em tempo real recebem a atualização. A lista e o replay conservam uma entrada e o único `ARTIFACT_CREATED` daquela criação. [R7, D7, A4]

**Caminhos públicos e do agente.** No detalhe, `chatFile` vale `/api/tasks/<taskId>/chat` e `artifactsFile` vale `/api/tasks/<taskId>/artifacts`. A UI lê esses recursos por HTTP. `attachmentsDir` e `artifactsDir` apontam para `.kanban/<taskId>/attachments` e `.kanban/<taskId>/artifacts` sob o cwd do worker. Cada arquivo anunciado é materializado em `<cwd>/<ref.path>` antes do run, inclusive os artefatos de filhas enviados ao pai. A criação pela ferramenta disponibiliza o novo artefato no cwd após o commit. Validar tarefa, tipo, basename e contenção do destino, inclusive links simbólicos. Uma falha de materialização identifica a referência e impede o início com um caminho ilegível. [R2, R7, R9, D7, D10, A4]

**Recursos operacionais.** `TaskWorkspace` usa `<dataDir>/.swarm-runtime/<installationId>/`. O cwd é `tasks/<taskId>/workspace` e o mirror é `projects/<slug>/repo.git`, ambos sob essa raiz. Checkout e commits, merges, refs e remotes continuam sob Git, com o projeto em `<cwd>/<slug>`. A instalação, a tarefa e o run distinguem sockets e nomes de contêiner. Em Docker o supervisor monta o sandbox e traduz o cwd. Login, status e execução do Codex compartilham o `CODEX_HOME` nativo configurado para esse diretório de dados, com permissões privadas. As credenciais Git continuam no mecanismo externo existente. Ao preparar o run, o workspace reconstrói `.kanban/` e preserva os checkouts ao lado dela. [R4, R7, R9, R10, D5, D10, A4, A5]

**Settings e segredos.** O PATCH conserva a chave vazia reenviada para o mesmo nome de configuração, confirma a gravação e então aplica o agente padrão às tarefas seguintes. Em cada run Pi, a chave do provedor configurado prevalece sobre a variável do ambiente. Em Docker, resolver novamente o ambiente do provedor ao preparar cada worker. Causas de abertura/escrita expõem etapa e código, com omissão de senha, URL integral, parâmetros de SQL e chaves. A conexão ao banco é privada do serviço. Os agentes recebem apenas as credenciais necessárias à sua execução. [R1, R6, D6, D10, A3]

## Interaction / Sequence

1. `server` e `run` resolvem a URL, conectam com timeout, obtêm o lock, abrem o schema e leem identidade/Settings. Restauram o checkpoint válido e aplicam os eventos após `last_seq`. Na ausência do checkpoint, aplicam o histórico inteiro. O histórico completo alimenta cursores e contadores, inclusive IDs das famílias arquivadas. O próximo `seq` é o maior confirmado mais um. Só depois começam a escuta, o agendamento e o novo trabalho. [R1–R4, R8–R10, A1, A2]
2. O orquestrador prepara task, mensagens, IDs e `TaskHistory.prepare` em ordem. O append confirma em conjunto o upload e `MESSAGE_APPENDED`, os arquivos de `--attach` e `TASK_CREATED`, a criação/edição de artefato e seu evento, ou o progresso de fechamento e a transição associada. Após commit, avançar a projeção, a sequência e o histórico, emitir eventos, acordar dependentes e responder. O snapshot pode seguir a confirmação. [R2–R5, R7–R9, A1, A2, A4]
3. O replay aplica offsets de chat e os deltas de cada task/run, restaura IDs terminais consumidos pelos grupos, reconstrói índice de espera e orçamento e preserva espera humana. O `WAIT_ALL` reúne todos os resultados. O `ON_DEMAND` seleciona cada resultado disponível e conserva o consumo parcial e a nova espera registrada antes de entregar o próximo. A mensagem de evento conserva seu ID. O sucessor lê escopo, progresso e instruções de ambiente antes de montar o prompt. [R2, R3, D3, D4, A2]
4. O agente usa seu cwd, insumos e checkout nas execuções inproc e Docker. A verificação de entrega confirma a existência do conteúdo da tarefa no banco. `swarm run --attach` entrega a raiz Manager a `REVIEW`. O evento durável identifica task e run. O servidor sucessor pode apresentá-la e receber a decisão humana. No arquivamento, confirmar o evento com todos os IDs antes de remover a família da projeção ou limpar recursos Git locais. [R2, R7, R9, R10, A4, A5]

## Failure Modes & Rollback

- **Rejeição e desconexão.** Constraints de `seq` e `event_id` recusam duplicação ou colisão e preservam o original, inclusive se o conteúdo divergente tentar usar o mesmo ID. Uma falha antes do commit desfaz o lote e resulta em erro para o chamador. A aplicação fecha a admissão e a difusão de estado provisório, cancela o agendamento e encerra o escritor sem gravar snapshot de memória suja. `error/end` do cliente persistente invalida a sessão e sinaliza `writer:failed` ao processo, inclusive em repouso. Perda da resposta de COMMIT torna o resultado indeterminado ao cliente. O próximo escritor decide pela presença do evento no histórico após adquirir seu próprio lock, sem repetição automática do comando. [R1, R3, R4, A1]
- **Projeção e cache.** Cursor ausente, inválido ou adiantado invalida o checkpoint e força replay total. Falha de checkpoint após commit deixa o evento confirmado. Reconstruir pela cauda ou pelo histórico integral. Um workspace novo recupera bytes e continuidade do banco. Uma falha de Git ou de leitura do conteúdo identifica a operação no run e segue o tratamento de falha existente. [R2, R3, R7, R9, A2, A4]
- **Primeira abertura.** Parar o escritor anterior, conservar seu diretório, configurar um PostgreSQL vazio e iniciar o serviço. A inicialização instala o schema e apresenta quadro e projetos vazios, tema `system` e histórico de domínio vazio. O novo runtime usa diretório próprio, mesmo na colisão `task_1/oficina`. Os leitores de JSONL, reparo de linha, importação de projetos e movimentação de famílias legadas saem do caminho executável. [R1, R10, C1, A5]
- **Reversão.** Para voltar à aplicação anterior, encerrar o escritor novo, preservar banco e volume e reabrir a revisão anterior com seu diretório original. Os trabalhos criados em PostgreSQL continuam consultáveis pela versão PostgreSQL ao retomar a mesma conexão. Para recuperar o estado SQL perdido, restaurar um backup do banco e reabrir a versão que lê aquele schema. O corte não transfere trabalho entre formatos. [R3, R4, R10, C1, A1, A5]

## Non-Functional

- **Acesso e operação.** Consultas parametrizadas, conexão com prazos finitos e tabelas restritas ao papel de aplicação. Instalação nova usa DDL e dados confirmados numa transação. O papel deve ter direito de criar os objetos no schema escolhido. O logger continua na saída do processo. JWT/OAuth e sessões nativas de ferramentas seguem seus consumidores atuais. [R1, R4, R6, D6, D10]
- **Desenvolvimento.** `docker compose up --build -d` inicia aplicação e `postgres:17` com `pg_isready`, dependência saudável, URL interna pelo nome do serviço e volume PostgreSQL nomeado por projeto. Porta HTTP configurável, credenciais exclusivamente locais com defaults de desenvolvimento e arquivo `.env` opcional. `docker compose down` seguido de `up -d` conserva o volume. O teste acessa a aplicação no navegador e consulta o próprio PostgreSQL do Compose. [R12, C3, A6]
- **CI.** `pull_request.types` contém `opened`, `reopened`, `ready_for_review` e `synchronize`. O job exige PR com `draft == false` ou evento `push` filtrado em `master`. No PR, o check identifica o SHA de head e a revisão efetivamente testada por `actions/checkout`, que pode ser o merge de teste do GitHub. No push, identifica o commit integrado. O runner inicia o serviço PostgreSQL 17 do Compose em projeto e porta isolados e fornece `SWARM_DATABASE_URL` às suítes. Com dependências dos dois lockfiles, roda `pnpm test`, `pnpm --dir web test` e `pnpm test:browser`, incluindo escrita e leitura no banco real. O código de saída determina o resultado e o job encerra seu ambiente de teste. Os testes de provedores externos continuam opt-in. O Compose também atende ao desenvolvimento local. [R11, R12, C2, C3, A6]

## Architecture Traceability

| EARS | Decisão e contrato | Validação pelo consumidor | Base |
| --- | --- | --- | --- |
| R1 | Configuração em dois níveis e bootstrap anterior ao trabalho | AC1a/b com bancos A/B, diretório novo, erro da URL escolhida e inspeção de saída sanitizada nos dois comandos. | D2, A1 |
| R2 | Projeção ativa, família identificada no evento e conteúdo preservado | AC2 com detalhe, grafo e relatório, 404 dos membros e leitura dos dois marcadores binários no banco. | D4, A2, A4 |
| R3 | Eventos únicos, snapshot com chat, replay completo/cauda, continuidade e consumo por ID | AC3a–c com checkpoint antigo e ausente, espera nos dois modos, orçamento, espera humana e três tentativas para a mesma identidade. | D3, D4, A1, A2 |
| R4 | Lock de sessão, commit antes de publicação e interrupção do escritor | AC4a/b com dois processos, instalação independente, SIGKILL, cancelamento recusado e sucessor que lê o estado confirmado. | D9, A1 |
| R5 | Cadastro nos eventos de projeto e desvínculos na mesma transação | AC5 via rotas de projeto e detalhe após atualização, exclusão e reinícios. | D5, A3 |
| R6 | Settings compartilhado, efeito do PATCH após commit e resolver por run | AC6 com agente e tema alterados, chave vazia, precedência por provedor e resposta mascarada nos dois ciclos. | D6, A3 |
| R7 | BYTEA por tarefa, metadados/HTTP, cópia relativa ao cwd | AC7a–c com hex e MIME exatos, edição, chave inexistente, duas tarefas e workspace novo nos dois modos. Criar A (`41`), repetir A e substituir por B (`42 42`) com o mesmo nome. Após reinício, o GET devolve B, a lista contém uma entrada de dois bytes e há um único evento de criação. | D7, D10, A4 |
| R8 | `seq > cursor` global ou tarefa/filha direta e difusão confirmada | AC8 com WS/SSE reais e sequências de A, B e F após reinício. | D8, A1, A2 |
| R9 | CLI, anexos transacionais, checkout e retomada humana em REVIEW | AC9 com marca lida inproc/Docker e mesmo taskId/runId no banco, seguido do detalhe no servidor sucessor. | D2, D10, A4 |
| R10 | UUID por instalação/schema e separação de workspaces, mirrors e recursos do run | AC10a/b partindo da base anterior, com hashes, colisões reais de ID/slug e reabertura do mesmo PostgreSQL. | C1, A4, A5 |
| R11 | Eventos e condição de PR pronto ou push à master, PostgreSQL real | AC11 com matriz positiva/negativa, suítes e checks que identificam a revisão no GitHub. | C2, D13, A6 |
| R12 | Serviços web/banco, healthcheck e volume de desenvolvimento | AC12 com checkout novo, Browser, GET/POST, down/up e leitura independente pelo banco. | C3, D12, A6 |

## Architecture Decisions

As decisões materiais estão no ADR, nos contratos de composição e nos registros C1–C3 da especificação. A divisão de autoria de implementação é por responsabilidade — persistência produz os stores, execução produz o workspace e a integração dos consumidores, CI/Compose usam a configuração pública. [R1–R12, A1–A6]

## Open Questions

none

## Resume Point

Próxima ação do manager — revisar o candidato documental contra R1–R12 e os contratos entre os produtores. Bloqueios de autoria — nenhum.

## Readiness Gates

- [x] Regras do projeto, diretrizes de código e especificação aprovada conferidas.
- [x] Abordagens, custos, módulos e consumidores identificados.
- [x] Dados, contratos, limites de escopo, falhas e reversão definidos.
- [x] Cada requisito tem decisão técnica e prova de consumo especificadas.
- [ ] Revisão documental aprovada e registrada.

## Definition of Done

- [x] Estado durável, sequência de confirmação e contratos cobrem os requisitos aprovados.
- [x] Abertura da instalação, recuperação e reversão têm comportamento definido.
- [ ] Revisão documental do candidato aprovada.
