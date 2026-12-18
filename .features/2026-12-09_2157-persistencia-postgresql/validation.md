# Roteiro de validação da persistência PostgreSQL

Status: done
Created: 2026-12-09 23:59 UTC
Updated: 2026-12-10 00:32 UTC
Review: approved
Review method: independent
Review evidence: Candidato 23c9611bb9ef66a4531514e4a2ecbcb023871ea7ad3554f2a92833b9aae2f768, aprovado em 2026-12-10 00:05 UTC. O parecer independente aceitou V1–V13 e as três correções substantivas da rodada 1. JEV gen-dec-1796861041-glI6FELSkFS8KS5WgML1 (typesafe/jev-1.13-20260917, custo USD 0.001254666, faixa favorável ≥0,90 e desfavorável ≤0,10): plan_cobertura=0.86, plan_sequencia=0.77, plan_economia=0.77, valid_fluxos=0.69, valid_asserts=0.86, valid_ferramentas=0.88, valid_transicao=0.93, valid_operacao=0.95, consistencia=0.88. Entrada e resposta em /tmp/codex-evidence-cN0NYT/review/plan-23c9611bb9ef-{request,response}.json.

## Contexto de execução

Requisitos e valores esperados constam em [spec.md](./spec.md). O modelo de eventos, tabelas, lock de sessão, referências dos arquivos e atualização de um artefato com mesmo nome constam em [arch.md](./arch.md). O comparativo da instalação anterior usa `de1c9a2`. A referência integrada para a UI e as portas do gate é `1f4216c`. O comando atual `pnpm test:browser` executa em série `web/e2e/board-session.test.mjs` e `web/e2e/ux-regression.test.mjs` com o helper `web/e2e/chrome-session.mjs`. A aplicação escuta na porta 35000 do contêiner. Para o host use `docker compose port kanban 35000` e `docker compose port postgres 5432` a cada subida. Os produtores coletam os dados e o validador independente confere o mesmo candidato e o efeito recebido pelo consumidor.

Use PostgreSQL 17 real. Cada cenário recebe um banco/schema privado criado pela fixture ou pela composição da tarefa. Servidor, CLI, worker e conexão de inspeção de um cenário apontam para a mesma instalação. Guarde SHA, data, instalação/schema, modo, URL local, IDs, status, saídas SQL/HTTP sanitizadas e capturas exclusivamente em diretório externo. As evidências iniciais estão em `/tmp/codex-evidence-cN0NYT`, abreviado como `$PROVAS` nos comandos. Nunca despejar `swarm_settings.settings`, variáveis de ambiente ou parâmetros SQL com segredos.

### Ambiente e comandos comuns

Na raiz do candidato, com Docker Compose, pnpm e navegador disponíveis, reserve um projeto e portas exclusivos. `0` solicita portas livres ao Docker. Para repetição do teste de transição ou dos workers, use os schemas individuais do lote e o diretório externo de provas. Mantenha a cópia anterior intacta.

```bash
export PROVAS=/tmp/codex-evidence-cN0NYT
EVIDENCIA=$(mktemp -d /tmp/codex-evidence-kanban-pg-XXXXXX)
export EVIDENCIA
export COMPOSE_PROJECT_NAME="kca-pg-$(basename "$EVIDENCIA" | tr '[:upper:]' '[:lower:]')"
export SWARM_PORT=0 POSTGRES_PORT=0
docker compose up --detach --wait postgres
PG_ADDR=$(docker compose port postgres 5432)
export SWARM_DATABASE_URL="postgresql://kanban:kanban@$PG_ADDR/kanban"
sql() { docker compose exec -T postgres psql -X -v ON_ERROR_STOP=1 -U kanban -d kanban "$@"; }
```

Para a prova integrada da aplicação, `docker compose up --build --detach --wait` e `BASE="http://$(docker compose port kanban 35000)"`. Use `curl -fsS "$BASE/health"`, `curl -fsS "$BASE/api/tasks"` e `curl -fsS -H 'Content-Type: application/json' -d '{"message":"pedido-27","execute":false}' "$BASE/api/tasks"`. Os payloads mencionados nos cenários usam esse mesmo cabeçalho. Em testes de outro escritor, interromper somente o `kanban` deste projeto ou usar schemas próprios. Para E2E em processo, `pnpm build:src` produz `node dist/cli/index.js server` e `node dist/cli/index.js run`. O harness escolhe porta local por operação e fecha apenas os PIDs que abriu.

Consultas comuns, usando o schema do cenário pela conexão independente:

```sql
SELECT seq, event_id, record->>'type', record->>'taskId', record->>'runId'
FROM swarm_events ORDER BY seq;

SELECT task_id, kind, original_name, octet_length(content), encode(content,'hex')
FROM swarm_files ORDER BY task_id, kind, name;

SELECT installation_id, schema_version FROM swarm_installation;
```

Os comandos Vitest abaixo identificam os arquivos versionados a reutilizar ou fortalecer depois da prova. Nos casos cujo teste atual só observa a referência, a asserção especificada abaixo precisa ser incorporada. Na comparação entre base e candidato, use a entrada comum do consumidor, os mesmos dados, versões e o resultado antes/depois no mesmo cenário. A base grava em arquivo, portanto os testes de regressão que dependem do bootstrap PostgreSQL só se aplicam ao candidato.

## Validation Plan

### V1 — Configuração e inicialização · R1 / AC1a–b

Prepare dois bancos vazios A e B no PostgreSQL da tarefa. Defina `CONFIG="$EVIDENCIA/swarm.yml"`. Com esse arquivo apontando `database_url` para B, inicie `node dist/cli/index.js server --config "$CONFIG"` com `SWARM_DATABASE_URL` de A. Crie `pedido-27` por POST, reinicie o mesmo banco com outro `SWARM_DATA_DIR` e leia o ID em `GET /api/tasks/<id>`. Consulte A/B: só A contém o evento. Reinicie com `env -u SWARM_DATABASE_URL node dist/cli/index.js server --config "$CONFIG"` e crie `pedido-28`, presente somente em B. Repita `server` e `run pedido-29` com URL de ambiente indisponível e senha fictícia identificável, mantendo B acessível. Exigir saída diferente de zero, erro de conexão, nenhuma escuta/escrita alternativa e ausência da senha e URL integral em stdout/stderr. Regressão de configuração e processos: `pnpm exec vitest run src/__tests__/infrastructure/config.test.ts src/__tests__/e2e/history-writer.e2e.test.ts`.

### V2 — Família arquivada · R2 / AC2

Crie pelo fluxo do Manager uma raiz com anexo `raiz.bin` (`00a6`) e filha com `filha.txt` (`66370a`), além de outra raiz pendente. Confira `GET /api/report/graph` e a filha em `GET /api/tasks/<raiz>`. Cancele a raiz, arquive na coluna Canceladas e confirme a ação. O equivalente HTTP é `POST /api/tasks/archive` com `{"status":"CANCELLED"}`. Reinicie, abra o quadro e verifique que apenas a pendente aparece e `GET /api/report/summary` conta uma. Os dois detalhes arquivados devolvem 404. Na consulta SQL, os IDs das duas tarefas e os bytes originais permanecem, e `TASK_ARCHIVED.payload.archivedTaskIds` contém os dois IDs. Guarde captura, respostas, evento e hex. Regredir pelo HTTP em `pnpm exec vitest run src/__tests__/e2e/task-lifecycle.e2e.test.ts`.

### V3 — Replay, dependências e identidade · R3 / AC3a–c

No servidor real, guarde checkpoint com tarefa pendente, cancele-a e interrompa só o escritor da prova depois do evento durável. Reabra o mesmo schema primeiro com o checkpoint anterior e depois sem a linha em `swarm_snapshot`, alterada apenas na fixture isolada. O detalhe fica `CANCELLED`, o chat tem uma mensagem, novas tarefas e eventos recebem IDs novos e o próximo `seq` supera o maior persistido. Observe a ordenação na consulta SQL.

Exercite duas famílias independentes com filhas A e B, resultados `alfa` e `beta`, um grupo por modo. Complete A deixando B ativa. Em `WAIT_ALL` o pai continua aguardando. Em `ON_DEMAND` o worker recebe `alfa` e declara nova espera por B. Reinicie nesse ponto, complete B e compare os IDs de eventos no chat do pai. O primeiro modo entrega ambos juntos. O segundo entrega só `beta` no acionamento posterior. Cada ID terminal aparece uma vez e a raiz fica `REVIEW`. Confronte no worker o escopo `revisar nota`, o progresso `nota recebida` e `pnpm test`, uma tarefa de 13 tokens conserva a métrica e uma espera humana permanece até receber resposta. Para a identidade E, repita o mesmo registro confirmado e tente usar E com outro conteúdo. O original permanece íntegro, o conflito é identificável e após replay há uma única mensagem `primeira`. A recusa antecipada pela constraint satisfaz esse último caso. Regressões: `pnpm exec vitest run src/__tests__/e2e/resilience.e2e.test.ts src/__tests__/application/rehydrate.test.ts src/__tests__/application/resume-rewait.test.ts src/__tests__/infrastructure/event-store.test.ts`.

### V4 — Sessão exclusiva e falhas · R4 / AC4a–b

Mantenha o primeiro `server` com registro confirmado. Abra `server` e `run` apontados para o mesmo banco/schema a partir de outros diretórios. Ambos devem indicar escritor ativo, terminar com erro e conservar a contagem de eventos. A mesma configuração com outro schema abre e os dados ficam independentes. Correlacione `pg_locks`/`pg_stat_activity` com o PID de backend: um proprietário por schema durante a vida inteira da sessão. Encerre só o PID do primeiro processo de teste com SIGKILL e grave pelo sucessor com o próximo ID. Em outra instalação, faça o banco recusar especificamente o cancelamento após a criação bem-sucedida. `DELETE /api/tasks/<id>` falha e o sucessor encontra a tarefa pendente e nenhum `TASK_CANCELLED`. Em falha de confirmação incerta, o escritor encerra as mutações e o sucessor decide pelo histórico confirmado. Conservar código SQLSTATE/etapa sanitizada e comparar efeitos associados. `pnpm exec vitest run src/__tests__/e2e/history-writer.e2e.test.ts src/__tests__/infrastructure/event-store.test.ts`.

### V5 — Cadastro e vínculos · R5 / AC5

`POST /api/projects` com `{"slug":"oficina","name":"Oficina","defaultBranch":"main"}`, `POST /api/tasks` com `{"message":"contrato oficina","projectIds":["oficina"],"execute":false}` e `PATCH /api/projects/oficina` com `{"defaultBranch":"develop"}`. Reinicie e confira `GET /api/projects/oficina`, o detalhe e a tela de projetos. Exclua com `DELETE /api/projects/oficina`, espere 204 e reinicie. Agora projeto 404, tarefa 200, `projectIds=[]` e o stream persistido conserva a exclusão e o desvínculo. `pnpm exec vitest run src/__tests__/infrastructure/api/routes.test.ts src/__tests__/application/rehydrate.test.ts`.

### V6 — Configuração efetiva e máscaras · R6 / AC6

Dois ciclos do servidor no mesmo banco. No primeiro, `GET /api/settings` retorna `pi`. No `PATCH /api/settings`, salve `agent=codex`, `appearance.theme=dark` e um provedor de teste com `name=fast`, `provider=deepseek`, `modelId=m`, `enabled=true` e chave fictícia `ABCD1111WXYZ`. A resposta e o GET exibem `ABCD****WXYZ`. Antes do reinício, uma nova tarefa sem override resolve `codex` e um run explicitamente Pi usa a chave configurada apesar da chave diferente no ambiente. Reenvie o provedor com chave vazia, reinicie, confira máscara, tema e mesmo roteamento. Em um caso separado sem chave salva, o provedor deve reconhecer a do ambiente. Conferir a resolução por run também no worker Docker. Usar provedor/instrumentação local que reporte somente a fonte reconhecida. `pnpm exec vitest run src/__tests__/infrastructure/settings-store.test.ts src/__tests__/infrastructure/api/routes.test.ts src/__tests__/cli/orquestrator-factory.test.ts`.

### V7 — Bytes, referências e substituição de artefato · R7 / AC7a–c e decisão A4

1. Envie `POST /api/tasks/<id>/attachments` com `{"fileName":"amostra.bin","contentBase64":"AP9CCg=="}`. Use um segundo cartão com marcador diferente. Reinicie e faça o agente ler do próprio cwd, em `inproc` e `docker`. Espere `00ff420a` e quatro bytes no primeiro, o marcador correto no segundo. `chatFile` e `artifactsFile` são strings com rotas da tarefa. `attachmentsDir` e `artifactsDir` referenciam os diretórios sob `.kanban/<id>`. A UI lê chat e artefatos nas rotas existentes. Confira 404 para o mesmo nome numa tarefa sem o arquivo.
2. No mesmo run, o worker cria `saida.md` com a ferramenta `create_artifact` e texto `A`. Anote o cursor e repita os mesmos bytes. A sequência permanece e a lista tem uma entrada. Reutilize o nome com `BB`. O worker ativo lê `4242`, o GET e SQL devolvem dois bytes e o stream recebe `TASK_UPDATED` com novo tamanho e caminho. Após reinício, o GET devolve `BB`, a lista contém uma entrada de tamanho 2 e o histórico tem um único `ARTIFACT_CREATED`.
3. Abra o artefato na interface, edite para `rev2` seguido de LF e salve. O `PUT /api/tasks/<id>/artifacts/saida.md` com esse conteúdo responde 200 com o detalhe JSON da tarefa, incluindo a entrada atualizada de tamanho 5. Inicie um novo processo sobre o mesmo banco. O `GET /api/tasks/<id>/artifacts/saida.md` retorna cinco bytes `726576320a` com MIME `text/markdown`. A listagem `GET /api/tasks/<id>/artifacts` contém uma única entrada `saida.md` de tamanho 5. A conexão SQL independente confirma `encode(content,'hex')='726576320a'` e `octet_length(content)=5`. A verificação de entrega reconhece o artefato. Guarde respostas distintas do PUT e dos GETs, SQL, eventos, quatro campos do detalhe e captura do navegador.
4. Reutilizar `pnpm exec vitest run src/__tests__/e2e/realtime-artifacts.e2e.test.ts`. A versão de base verificava nome e referência no upload. A regressão deve ler os bytes no worker e verificar a substituição por nome. As duas provas operacionais de runtime também alimentam V9.

### V8 — Reabertura de streams · R8 / AC8

Abra WS e `curl -N "$BASE/api/events"`. Anote cursor `n` e desconecte. Em período controlado, confirme eventos de uma raiz A, outra raiz B e filha direta F de A nas posições `n+1,n+2,n+3`. Reinicie. Pelo WS, envie `{"type":"subscribe","sinceSeq":n}` usando o número observado. Repita com `taskId` de A e de B. Pelo SSE, use `curl -N -H "Last-Event-ID: $CURSOR" "$BASE/api/events"` e as rotas `/api/events/<id>` dos filtros. Nos eventos de catch-up antes do estado atual, exigir global [1,2,3], A [1,3] e B [2] em deslocamentos a partir de `n`. Conferir também o próximo evento ao vivo exatamente uma vez e a reconciliação do quadro. Guardar frames/SSE, cursor e `seq` no banco. `pnpm exec vitest run src/__tests__/e2e/realtime-artifacts.e2e.test.ts`.

### V9 — CLI, checkout e processo sucessor · R9 / AC9

Pela CLI, use `printf 'pedido417' > "$EVIDENCIA/pedido.txt"` e `node dist/cli/index.js run 'Leia o anexo e devolva o conteúdo' --attach "$EVIDENCIA/pedido.txt"` com configuração de teste do Manager. O worker lê `pedido417` do próprio cwd e o resultado chega a `TASK_REVIEW` no PostgreSQL. Registre `taskId`, `runId` e a referência do anexo confirmada na criação, incluindo o ID, o nome e o tamanho. Encerre somente o processo CLI isolado da prova após esse evento.

Com o novo `server` no mesmo banco, `GET /api/tasks/<id>` devolve a mesma tarefa em `REVIEW` e o resultado do run. No chat contido em `metadata.taskChat`, o anexo conserva o mesmo `id`, `originalName=pedido.txt`, `sizeBytes=9` e a referência criada pela CLI. Usando essa referência e o mesmo ID de tarefa, a conexão independente consulta `swarm_files` e confirma os nove bytes `70656469646f343137`, que o worker leu como `pedido417`.

O cenário Git parte da API: `POST /api/projects` cria `oficina` com a URL do repositório de teste que contém `checkout-184`. `POST /api/tasks` com `projectIds=["oficina"]` cria a tarefa desse cenário. O worker lê `checkout-184` no worktree. O servidor sucessor devolve `projectIds=["oficina"]` no detalhe dessa tarefa. Executar os dois cenários em `inproc` e `docker` e conferir a ausência da URL SQL no ambiente do agente. Regressões de processo em `pnpm exec vitest run src/__tests__/e2e/history-writer.e2e.test.ts src/__tests__/e2e/agent-isolation-matrix.e2e.test.ts`, cobrindo a CLI por `--attach` e o vínculo por POST.

### V10 — Atualização desde a base e colisão real · R10 / AC10a–b

Começar com o conjunto gerado executando `de1c9a2` por HTTP e worker. `transicao/legado-completo.json` contém os 31 hashes, `task_1`, projeto `oficina`, chat `legado-37`, anexo, artefato, tema `dark` e sentinelas em mirror e workspace. Copiar a origem para a área externa da execução e apontar a versão nova para essa mesma cópia com `SWARM_DATA_DIR` e PostgreSQL privado vazio. Primeiro acesso: quadro e projetos vazios, tema `system` e nenhum evento de domínio no banco. Recriar `task_1`/`oficina` com checkout novo e anexo marcado. O worker observa os marcadores novos e o caminho sob `.swarm-runtime/<installationId>`, e o marcador antigo fica ausente. Arquivar a tarefa, reiniciar e comparar eventos, bytes do banco e os 31 hashes da origem, incluindo o mirror e o workspace.

No ambiente já preparado do lote, `python3 "$PROVAS/transicao/provar-candidato.py"` usa a cópia anterior, o contêiner PostgreSQL de teste da tarefa e as variáveis privadas `SWARM_DATABASE_URL`, `KCA_TEST_SCHEMA` e `PGOPTIONS` correspondentes ao novo schema. Para uma instalação replicada, adaptar os mesmos passos ao banco criado acima. Guardar o resumo e os hashes antes/depois. Reaproveitar o E2E de processo `src/__tests__/e2e/history-writer.e2e.test.ts` para a regressão versionada após provar essa primeira utilização.

### V11 — Matriz de CI e resultados remotos · R11 / AC11

Execute `node "$PROVAS/ci/event-tools/matrix.mjs" .github/workflows/tests.yml` contra o YAML candidato. Para PRs abertos e reabertos, `ready_for_review` e `synchronize`, os estados prontos executam as suítes. Abertura, reabertura e commits de draft ficam dispensados. Push à `master` executa e push de outra branch sem PR elegível ou de tag fica dispensado. Verifique o resultado mesmo quando o GitHub exibir um job como pulado. A parte local de V11, conferida antes de ready, inclui a matriz e o gate do candidato com `pnpm test`, `pnpm --dir web test` e `pnpm test:browser` com PostgreSQL real e pelo menos uma escrita/leitura observada. Cada falha de suíte deve produzir conclusão de falha, inclusive no script do navegador. Use a saída de um teste negativo controlado ou um registro de falha associado ao workflow. A matriz isolada não comprova a execução real das suítes. A parte remota de V11 tem dois marcos. O check do PR pronto precisa passar antes do merge. O check do push à `master` precisa passar após o merge e antes da Release. Em cada marco, registrar URL, evento, SHA do head/merge testado, conclusão e saída pertinentes por `gh pr checks "$PR"` e `gh run list --workflow tests.yml --limit 10`. Não disparar reexecuções de rotina nem injetar falha no repositório remoto.

### V12 — Desenvolvimento com Compose · R12 / AC12

Num checkout limpo, sem arquivo de ambiente privado e com as portas e volumes da tarefa, execute `docker compose up --build --detach --wait`. Abra no navegador o endereço retornado por `docker compose port kanban 35000`, verifique `/health` 200, clique em criar, digite `compose-37` e confirme em **Criar**. Anote o ID em Inbox/API e localize `TASK_CREATED` e a mensagem no PostgreSQL pelo cliente da composição. Execute `docker compose down`, preserve os volumes e suba de novo com `docker compose up --detach --wait`. Recalcule o endereço se a porta for dinâmica. Abra o mesmo cartão no navegador e confira o ID, mensagem e `PENDING`. A consulta SQL retorna a mesma criação e o UUID da instalação. Registrar telas antes/depois, respostas, SQL e serviços saudáveis. Ao fim, desligar somente esta composição.

### V13 — Aceite integrado e publicação

1. **Draft → ready.** Conferir V1–V10, V12 e a parte local de V11 para o mesmo candidato. Isso inclui a atualização da instalação anterior, o funcionamento do Compose e o gate local do workflow uma vez no candidato estável. O validador independente reabre o material sanitizado no draft e confere revisão, cobertura e resultados. Registrar a revisão efetiva e promover o PR.
2. **Ready → merge.** Aguardar o check remoto do PR para o candidato que ficou pronto e os demais checks obrigatórios. Conferir suas URLs, SHAs e conclusões. O merge ocorre após aprovação desses checks.
3. **Merge → Release.** Identificar o commit integrado à `master` e acompanhar até aprovação o check do push correspondente. Só então publicar a GitHub Release e verificar a tag, inclusive a dereferência de tag anotada, contra esse commit. Evidências remotas incluem `gh pr view "$PR" --json url,state,mergeCommit,headRefOid,statusCheckRollup`, `gh run list --branch master --workflow tests.yml` e `gh release view "$TAG" --json url,tagName,targetCommitish`. Uma falha de acesso, runner ou check é atribuída ao marco correspondente.

## Validation Progress

Em 09/12, as provas iniciais abaixo estão identificadas por seu diretório relativo a `$PROVAS`. O veredito do validador independente e o vínculo ao SHA do candidato final continuam pendentes em cada V#.

| Item | Estado da coleta | Evidência observada e próxima conferência |
| --- | --- | --- |
| V1 | Parcial | `dados/prova-store-final.txt` confirma abertura e retomada. Cobrir seleção A/B e erro sanitizado de `server` e `run`. |
| V2 | Parcial | `transicao/candidato-a_lgdezk/resumo.json` cobre bytes de uma tarefa arquivada. Conferir família de dois membros via quadro e relatório. |
| V3 | Parcial | `dados/prova-store-final.txt` mostra chat no snapshot e `dados/testes-focados-final.txt` registra 17 testes focados de stores. Fechar replay sem checkpoint, dois modos com duas dependências, contexto, métrica e identidade E. |
| V4 | Parcial | `dados/sonda-sigkill.txt`, `dados/rejeicao-evento-bytea.txt` e `dados/commit-incerto.txt` registram sucessão, rollback e encerramento após confirmação incerta. Fechar cancelamento real, concorrência da CLI e schema independente na revisão integrada. |
| V5 | Parcial | `runtime/prova-inproc-c/resultado.json` mostra o checkout do projeto. Falta o ciclo HTTP de edição, exclusão e desvínculo persistido. |
| V6 | Parcial | `dados/prova-store-final.txt` e `runtime/prova-docker-c/resultado.json` mostram Settings retomado e worker sem URL do banco. Completar o cenário de chave por fonte e máscara nos dois ciclos. |
| V7 | Parcial | `runtime/prova-inproc-c/resultado.json` e `runtime/prova-docker-c/resultado.json` mostram upload `00ff420a`, substituição para `4242` no cwd/GET e edição `726576320a`. Conferir repetição idêntica por seq, atualização em tempo real, segundo cartão e reabertura no SHA final. |
| V8 | Pendente | Teste preexistente de WS cobre parte da reconexão. Coletar SSE, filha direta, B e transição ao vivo no mesmo candidato. |
| V9 | Coletado nos dois modos | Os dois `runtime/prova-*-c/resultado.json` registram `pedido417`, `REVIEW` e o resultado no sucessor. Base comparável em `runtime/base-verificada/resumo.json`. Conferir o ID do anexo no detalhe do sucessor, seus bytes correlacionados e `projectIds` na tarefa criada por POST. |
| V10 | Coletado | `transicao/candidato-a_lgdezk/resumo.json` confirma colisões, 31 arquivos com hash preservado, checkout novo, bytes, arquivamento e reinício. O arquivo nativo criado pelo Codex é identificado separadamente. Conferir o SHA associado. |
| V11 | Parcial | `ci/matriz-candidata.json` e `ci/actionlint-candidate.log`. Resultados reais do pipeline do candidato, PR pronto e push à `master` pendentes. |
| V12 | Parcial | `ci/compose-pre-runtime/reopen.json` e capturas mostram a UI. `ci/compose-pre-runtime/tabelas-aplicacao.txt` registra zero tabelas na imagem anterior à integração. Repetir com o produto PostgreSQL e consultar o registro na mesma execução. |
| V13 | Pendente | Check do PR, check da `master`, evidência publicada e release devem corresponder à revisão final. |

## Retomada e retestes

Preservar os resultados, registrar novos SHA/diffs e anexar evidência adicional por V#. Falha volta ao produtor responsável pelo lote no [plano](./plan.md). Repetir o menor fluxo impactado e conferir com o mesmo validador independente e marcar `pass` somente após prova suficiente do consumidor. Nos demais casos registrar `fail` ou `blocked` com a causa. Arquivos brutos permanecem fora dos worktrees. O PR recebe evidência sanitizada acessível ao revisor.

## Execução consolidada em 10/12

Os relatórios abaixo estão sob `/tmp/codex-evidence-cN0NYT` e usam entidades de teste. O PR publica os valores observados e as imagens que o revisor pode abrir.

| Cenários | Execução observada | Evidência |
| --- | --- | --- |
| V1, V5 | Dois schemas com a mesma CLI e novos diretórios confirmaram a precedência e a recusa de abertura em server e run. O ciclo de projeto e vínculo passou por três processos. | `transicao/selecao-r8a6mi0q/resumo.json` |
| V2, V8 | Raiz e filha arquivadas com bytes recuperáveis (00a6 e 66370a) e uma tarefa no relatório. No cursor 6, ambos os transportes entregaram 7–9 no global, 7/9 para a raiz e 8 para a independente. | `transicao/familia-lcWZ6i/resumo.json` |
| V3, V4 | 17 testes de stores e 10 de CLI, inclusive veto a segundo escritor, falha de gravação e recuperação sem snapshot. Regressões verificaram WAIT_ALL/ON_DEMAND, 13 tokens e entrega do resultado correto no sucessor. | `dados/testes-focados-final.txt`, `runtime/historico-{base,candidato-final}.log`, `runtime/prova-53d-escritor/resultado.json`, `regressoes/final-e2e-c.txt` |
| V6, V7, V9 | O provedor distinguiu cadastro de ambiente. Nos dois workers, `pedido417` foi lido do cwd e entrou em REVIEW. O servidor sucessor confirmou anexo, projeto, MIME e 5 bytes no GET e no banco depois da edição. | `runtime/prova-53d-{settings,inproc,docker}/resultado.json` |
| V10 | Banco e quadro vazios perante a instalação anterior, 31 hashes íntegros depois de executar e arquivar uma tarefa com mesmo ID e slug. | `transicao/candidato-a_lgdezk/resumo.json` |
| V11, V12 | Matriz dos gatilhos 11/11, actionlint aprovado e 7 testes de navegador no checkout com a nova UI. Compose subiu com PostgreSQL 17.12; task_1 permaneceu PENDING após down/up e o mesmo evento foi lido por SQL. | `ci/matriz-candidata.json`, `ci/browser-integrado-AIpyDU/teste.log`, `ci/compose-integrado-gqnz9J/{create,reopen}.json` |

Código em `53d502a` e regressões consolidadas em `c5087ce`. A QA executou 208 testes em 23 arquivos e a checagem TypeScript. Os três casos opt-in de provedores externos ficaram fora da execução local. O gate de entrega e a confirmação remota de V11/V13 seguem em andamento.

## Aceite funcional do candidato publicado

Candidato `1d2362823c633d8e13c047655189d3b00423988c`, base `1f4216c1a95718cb9698d788d3df2e72a2591deb`, PR #5. As linhas de acompanhamento anteriores descrevem os estágios de trabalho anteriores. A verificação independente em 10/12 confirmou V1–V10 e V12.

| Critérios | Resultado | Prova que fecha a cobertura |
| --- | --- | --- |
| V1, V10 | pass | A CLI selecionou schemas independentes, recusou a conexão inválida com causa sanitizada e usou um banco novo vazio. Mesmo reutilizando os IDs, todos os 31 arquivos da instalação anterior conservaram seus hashes. `transicao/candidato-bhrjvmrh/resumo.json`, `transicao/selecao-mrunabbe/resumo.json`. |
| V2, V8 | pass | Um navegador observador recebeu o evento de arquivamento de raiz e filha enquanto a página seguia aberta. O quadro mostrou só a tarefa independente ao vivo e após reiniciar. Outra página retomou do cursor 1 e mostrou os registros 2 e 3 uma vez. Filtros e sequências dos protocolos foram confrontados com o SQL e com o replay do evento 14. `ci/browser-9e537-v28-so0iga/indice.json`, `transicao/familia-FjA966/resumo.json`. |
| V3, V4 | pass | O sucessor restaurou WAIT_ALL, ON_DEMAND, chat, custos, validação e a transação do escritor. A primeira prova de revalidação da subtarefa retornou PROCESSED na base; na correção, os dois modos de retomada retornaram WAITING. A violação SQL induzida devolveu 23514 e manteve 23 eventos. `runtime/v3-validacao-{base-b,fix-a}/resultado.json`, `runtime/v3-recusa-fix/resultado.json`, `runtime/prova-e2a-escritor/resultado.json`. |
| V5 | pass | Editar para develop, reiniciar e excluir um projeto vinculado preservou a tarefa. Desvínculo e exclusão têm a mesma identidade de transação no SQL. `ci/browser-9e537-v28-so0iga/v5-HEiCXQ`, `regressoes/revisao-candidato-verificado.log`. |
| V6 | pass | Oito execuções do cliente Pi contra um provedor HTTP local nos dois modos de worker identificaram a chave de cadastro e a do ambiente, inclusive no processo sucessor. `runtime/v6-e2a-{inproc,docker}-a/resultado.json`. |
| V7, V9 | pass | O arquivo pedido417 chegou ao cwd do agente da CLI. O servidor sucessor abriu o anexo e aprovou a mesma tarefa. O navegador editou um artefato, e outro processo devolveu os cinco bytes corretos por GET e SQL. `regressoes/revisao-candidato-verificado.log`, `ci/browser-9e537-v28-so0iga/v7-OUiUvF`, `runtime/prova-e2a-{inproc,docker}/resultado.json`. |
| V12 | pass | Compose subiu a aplicação e o PostgreSQL 17.12. No browser das duas subidas, task_1 permaneceu PENDING. No banco, evt_1, mensagem compose-37 e UUID f5ff13c3-a95e-4c92-9b89-d49ce015456f coincidiram. `ci/compose-integrado-S2KrWT`, `entrega/compose-1d23628.log`. |
| V11, parte anterior ao gate | pass | A matriz dos onze gatilhos e o actionlint confirmaram o workflow. Cada um dos três comandos reais retornou 1 para uma asserção negativa controlada, reproduzida em checkout de teste isolado, com os scripts da revisão final. `ci/matriz-1d23628.json`, `ci/negativo-1d23628-36zz_2dn`. |

O diff de 9e537d9 para 1d23628 inclui três arquivos de teste. Os hashes da QA confirmam 26/26 nos três arquivos de regressão. O PR publicou quatro capturas verificadas por download e hash. As quatro discussões originais têm resposta no GitHub e estão resolvidas. O gate de entrega, a conferência remota em PR pronto e o acompanhamento da master são registrados em seguida, ao atingir cada etapa.

Às 00:25 UTC o parecer independente READY foi publicado para o candidato 1d23628, com confirmação da revisão 6271689765 no GitHub. A execução integral de V11 local pelo act nesse mesmo SHA terminou com código 0. Passaram 495 testes de backend, 81 de interface e sete de navegador. Quatro testes live de provedores dependem de ativação explícita. Dois testes de empacotamento dependem do binário nativo codex. O runner dispensou esses seis casos condicionais. `entrega/gate-1d2362823c63-GJ9So4/{act.log,pr.json,resultado.json}`. A repetição de V1/V5, V2/V8 e V10 no SHA exato está em `transicao/selecao-bjjzx_b7`, `transicao/familia-tlavDq` e `transicao/candidato-np90dqaa`.

## Confirmação remota

| Critério | Estado | Verificação |
| --- | --- | --- |
| V11 | pass | No candidato 1d23628, o draft foi dispensado (48439215216). Após promoção, o GitHub executou backend, interface e navegador com PostgreSQL. As mesmas suítes passaram no push da master 3d118685. Em cada execução, 495 de backend, 81 de interface e 7 de navegador passaram. Quatro testes live e dois casos de empacotamento do Codex foram dispensados por suas condições. [CI do PR](https://github.com/allanbatista/kanban-code-agent/actions/runs/48439949384) · [CI da master](https://github.com/allanbatista/kanban-code-agent/actions/runs/48440210494) |
| V13 | pass | Após a revisão pública 6271689765, as cinco referências do candidato coincidiram. O squash 3d118685f81ae9969f774d7f8bb639d8c2c722f5 tem pai único 1f4216c e a mesma árvore do head. A tag v1.0.1 é anotada (objeto 0ab26d56) e resolve exatamente ao squash. A Release foi publicada às 00:31:50 UTC. Os quatro anexos públicos foram baixados novamente com os mesmos hashes. [PR #5](https://github.com/allanbatista/kanban-code-agent/pull/5) · [Release v1.0.1](https://github.com/allanbatista/kanban-code-agent/releases/tag/v1.0.1) |

O repositório tem um único workflow, dedicado aos testes de PR e master, e zero ambientes ou deployments. O deploy de produção e seu smoke constam como `not-applicable`. O alvo de desenvolvimento foi exercitado com `docker compose up --build -d --wait`. A aplicação respondeu ao usuário nas portas publicadas pelo projeto de teste e recuperou o cartão após a recriação dos serviços. O último PostgreSQL isolado desta tarefa foi desligado com seu volume preservado. Metadados completos em `/tmp/codex-evidence-cN0NYT/entrega/encerramento-verificado.json`.

A verificação independente final de V11 e V13 também reabriu a release publicada e as quatro mídias do PR, consultou a associação da tag anotada à master e auditou os dois logs. GitHub Actions testou a referência de merge de ensaio d8809848c3b822ca02ea43a14f9eca73521d7a23 associada ao head 1d23628. O check do PR terminou às 00:29:16 UTC, o squash às 00:29:39 e o check do push da master às 00:31:24. Os dois critérios receberam pass.
