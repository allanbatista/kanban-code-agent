# Persistência do Kanban Code Agent em PostgreSQL

Status: done
Created: 2026-12-09 21:57 UTC
Updated: 2026-12-10 00:32 UTC
Workflow profile: full
Execution state: PostgreSQL integrado à master, CI aprovado nos dois gatilhos e versão v1.0.1 publicada.
Authorship checkpoint: 3 rodadas corretivas para diagnóstico.
Authorship budget: nenhum limite explícito.

## Índice derivado

| Artefato | Estado | Fonte |
| --- | --- | --- |
| Pedido | Entrega autorizada. C1, C2 e C3 registrados. | [Instruções do usuário](./user-instructions.md) |
| Especificação | `ready`. Revisão independente aprovada no candidato c8e94f5dded9. | [Requisitos e critérios](./spec.md#requirements-traceability) |
| Arquitetura | `ready`. Aprovada após uma rodada corretiva de substituição de conteúdo. | [Contratos](./spec.md#contract-and-persistence) |
| UX | `not-applicable`. A interface existente já cobre os fluxos. | [Contrato compartilhado](./spec.md#shared-contract) |
| Plano e validação | `done`. T0–T5 e V1–V13 passaram. A release está publicada. | [Critérios de aceite](./spec.md#requirements-traceability) |

Scope confirmed by user: spec:C1, C2, C3, dezembro de 2026. O pedido de entrega consta nas instruções.
Next action/source: entrega encerrada, com registros terminais no plano e na validação.
Blockers: nenhum esclarecimento de produto pendente.

## Evidências

- O inventário da base `de1c9a2` mapeia eventos, projeções, tarefas, projetos, configurações, anexos, artefatos e os caminhos que os agentes usam na execução. [Descobertas D1–D11](./spec.md#discovery-ledger)
- O Graphify confirmou a ligação de `createOrquestrator` e `OrquestratorDeps` com os adaptadores. A base usada foi uma cópia de `src/{cli,domain,application,infrastructure}` e `web/src` no SHA acima. Extratos locais: `/tmp/codex-evidence-cN0NYT/graphify-event-store.txt` e `/tmp/codex-evidence-cN0NYT/graphify-task-file-store.txt`.
- O PostgreSQL novo começa vazio inclusive com os arquivos anteriores presentes. [Decisões C1–C3](./spec.md#questions-and-decisions)

## Checkpoint inicial da especificação

A autoria da especificação durou 4 min 51 s, de 21:58:15 a 22:03:06 UTC em 2026-12-09. A versão conferida tem SHA-256 `b6e64fd4a51b9bbe3d78bf0232592f372730d5d51e1fbeba49b196bf9fc6d391`. A conferência direta identificou a pendência C1 em R10/AC10. Rodadas corretivas acumuladas: 0. Revisão documental aguarda C1.

## Entrega até produção

- O pedido de entrega autoriza o fluxo de PR, merge, tag, implantação pelo CI/CD do projeto e GitHub Release para a mudança de persistência. [Instrução do usuário](./user-instructions.md)
- A preparação está bloqueada. A branch `plan/persistencia-postgresql` e a `master` remota apontam a `de1c9a2`. O diff versionado está vazio e a consulta ao GitHub retornou zero PRs para essa branch. A especificação aguarda a política de transição dos dados existentes em [C1](./spec.md#clarifications-needed).
- A base contém `docker-compose.yml`. A API de GitHub Actions lista zero workflows, e o GitHub não registra deployments, checks ou contextos de status na base consultada. O pipeline e o alvo que implantam a aplicação precisam ser identificados antes de publicar em produção.
- Retomada após C1: fechar o contrato e o plano, implementar e validar a persistência, e continuar a entrega autorizada com o candidato resultante. Evidência da preparação em `/tmp/codex-evidence-cN0NYT/entrega-postgresql-preparo.json`.

## Retomada em 2026-12-09 23:37 UTC

O usuário definiu a primeira inicialização com PostgreSQL vazio e pediu um workflow de testes e um Compose para desenvolvimento local. O lote da especificação reabre R10 e inclui os dois novos usos. A referência histórica acima descreve a conferência antes desta decisão. O preparo operacional da entrega prossegue em paralelo, no worktree da feature.

## Provas de partida

- A API real na base criou uma tarefa, projeto e anexo e conservou o tema salvo. Um segundo conjunto anterior tem 31 arquivos com hash, incluindo artefato e marcadores de mirror e workspace. `/tmp/codex-evidence-cN0NYT/transicao/base-resumo.json` e `/tmp/codex-evidence-cN0NYT/transicao/legado-completo.json`.
- As sondas com PostgreSQL 17 comprovaram sessão exclusiva entre processos, armazenamento de bytes, propagação de falha e sucessão após interrupção. `/tmp/codex-evidence-cN0NYT/dados/sonda-node-postgres.txt` e `/tmp/codex-evidence-cN0NYT/dados/sonda-sigkill.txt`.
- A base exige um arquivo de ambiente para interpretar o Compose e não declara PostgreSQL ou workflow de testes. A CLI real com anexo e o servidor sucessor permitiram observar a revisão humana, assim como o caminho que o worker recebe para ler o anexo. `/tmp/codex-evidence-cN0NYT/ci/entrypoint-base.json` e `/tmp/codex-evidence-cN0NYT/runtime/base-verificada/resumo.json`.
- A primeira consulta da especificação revisada teve critérios inconclusivos. A revisão independente identificou ajustes de aceite, incluindo o comportamento da raiz da CLI em REVIEW. Rodada corretiva 1 em autoria; nenhuma decisão do usuário pendente.

## Lote operacional independente

A revisão da especificação confirmou R11 e R12. O usuário autorizou esses dois resultados diretamente em C2 e C3. O lote de CI e desenvolvimento local usa PostgreSQL 17 e a conexão SWARM_DATABASE_URL, com comprovação dos eventos de PR e subida real do Compose. O owner produtor_compose_ci_a01 prepara os arquivos de CI, Compose, configuração de exemplo e instruções de uso em seu checkout isolado. O smoke integrado e a publicação dependem do runtime PostgreSQL. O plano consolidará esse lote junto da implementação de dados.

Especificação aprovada após uma rodada corretiva. O revisor conferiu a CLI com a evidência de REVIEW e aprovação HTTP. A revisão após as correções tomou aproximadamente um minuto. Próxima folha: arquitetura.

A autoria de arquitetura fechou a interface entre produtores. Uma sessão síncrona PostgreSQL por escritor, eventos e efeitos confirmados na mesma transação, um TaskStore para conteúdo e continuidade e materialização pelo TaskWorkspace no runtime. Os cadastros de projetos são projeções dos próprios eventos. A conexão e o namespace estável já têm consumidores definidos. Lote de dados isolado em impl/postgres-dados. O runtime fica no checkout da feature.

## Integração e provas em 10/12

A revisão independente confirmou o contrato de arquitetura em `0b6904f670e9`. O núcleo foi publicado na branch da feature em `8d7a0b4`, com a atualização do quadro da master (`1f4216c`) integrada em `7e8bd02`. A base anterior `de1c9a2` continua sendo a origem da amostra em arquivo. As provas do navegador na etapa de entrega usam a interface de `1f4216c`. A release anterior é `v1.0.0`.

| Prova no PostgreSQL 17.12 | Resultado observado | Referência em `/tmp/codex-evidence-cN0NYT` |
| --- | --- | --- |
| V1/V5 | A precedência ambiente e arquivo distinguiu pedidos em dois schemas. A exclusão do projeto removeu o vínculo da tarefa através de reinícios. | `transicao/selecao-r8a6mi0q/resumo.json` |
| V2/V8 | Quadro e relatório conservaram a raiz independente após arquivar a família. Ambas as APIs de eventos devolveram 7–9 no global, 7 e 9 para a família e 8 para a raiz independente. | `transicao/familia-lcWZ6i/resumo.json` |
| V4/V6 | A recusa SQL devolveu 500, preservou o estado PENDING e permitiu sucessor. A sessão Pi usou a credencial de Settings e a do ambiente nos casos previstos. | `runtime/prova-escritor-b/resultado.json`, `runtime/prova-settings-a/resultado.json` |
| V7/V9 | CLI com `--attach` e runs inproc/Docker leram os bytes a partir do cwd e enviaram resultado para revisão. O download do artefato após edição retornou o conteúdo esperado. | `runtime/prova-inproc-f/resultado.json`, `runtime/prova-docker-f/resultado.json` |
| V10 | A instalação iniciou vazia. A tarefa e o projeto novos reutilizaram os IDs do legado. O worker leu o novo checkout e anexo; após arquivamento e reinício, os 31 arquivos anteriores conservaram os hashes. | `transicao/candidato-a_lgdezk/resumo.json` |
| V12 | O navegador criou `compose-37` (`task_1`), reencontrou o cartão após `down`/`up` e o PostgreSQL continha `1|evt_1|TASK_CREATED|task_1`. | `ci/compose-integrado-gqnz9J` |

O smoke integrado encerrou o projeto Compose de teste e seus volumes. Estão em andamento a regressão da CLI TS fora do diretório do projeto, as regressões do histórico e a documentação da operação.

Em 2026-12-10 00:09 UTC o par `23c9611bb9ef` recebeu aprovação independente. O fluxo distingue o gate local, o check de PR antes de merge e o check da master após o merge. A sessão independente de orientação reproduziu as instruções de persistência do AGENTS.md, SHA-256 `ae23b17c41ff5e1432b6a25be94961a17264f8ffd1cbb589b1e6508dc646fd4a`. O PR de UI prévio foi incorporado ao candidato.

## PR e rodada independente

PR #5 publicado em draft, com o candidato `e2a8834` e base `1f4216c`. As duas imagens do Compose retornaram HTTP 200 com os hashes originais. O workflow do draft foi marcado como skipped, run 48437412033. `entrega/draft-verificado.json`, `entrega/compose-e2a8834-uuid.log` e os registros em `ci/browser-v2578-PvN2TW/indice.json` contêm as provas. O GitHub App da mesma conta permitiu o fast-forward da branch quando o OAuth da CLI recusou a criação de um workflow.

A revisão do diff do PR em 10/12, 00:11:30–00:17:01 UTC, apontou quatro ações. O WebSocket publicava a raiz ainda presente durante o arquivamento, divergindo do replay do evento 14. Revalidação de uma filha reabria um grupo do pai apenas ao vivo e com snapshot. A cobertura permanente precisava exercitar exclusão de projeto vinculado e `run --attach` em subprocesso. A equipe reproduziu as duas diferenças de projeção antes de alterá-las. A primeira prova corretiva já confirmou o mesmo frame ao vivo/recuperado e a sequência do grupo do pai. Evidências `transicao/familia-RsBpit`, `transicao/familia-SbqBzL`, `runtime/v3-validacao-base-b`, `runtime/v3-validacao-fix-a` e review 6271614120. Uma rodada corretiva independente de produto em andamento.

A coleta semântica cobriu 63 arquivos de código/testes. O compilador aceitou o texto UTF-8 do supervisor da base, que continha um NUL em literal de template. Os bytes originais foram analisados. Em `e2a8834`, 275 blocos avaliados, 125 excluídos e 2.945 respostas; checkpoint em `entrega/jev.sqlite3`. Os oito arquivos adicionais de configuração, dependências e guias pertencem à inspeção independente.

### Candidato `1d23628`

As duas correções de produto foram demonstradas antes e depois em `9e537d9`. A revisão `1d23628` acrescentou cobertura para CLI com anexo e sucessor, desvínculo de projeto no mesmo commit SQL e replay da revalidação da subtarefa. O validador independente aprovou V1–V10 e V12, incluindo o Compose repetido nesse SHA. O PR recebeu quatro imagens públicas e respostas às quatro discussões. A segunda coleta JEV verificou 283 blocos atuais e 125 excluídos em 64 arquivos, com oito arquivos adicionais sob revisão independente. Foram 3.042 respostas, custo adicional USD 0,005613972. A janela do envio foi 00:23:38–00:23:41 UTC. A revisão GitHub começou às 00:23:17. A evidência detalhada consta em `entrega/julgamento-1d23628.md` e `validation.md`. O grafo atualizado tem 1.417 nós e 3.561 relações.


## Encerramento

T0–T5 e V1–V13 concluídos. A revisão de código teve uma rodada corretiva, além das três rodadas documentais registradas. O revisor independente reabriu o parecer READY, as quatro respostas e as provas no PR. O responsável concentrou promoção, squash, tag e Release. A conferência terminal reabriu os dois resultados do CI, os quatro PNG públicos, a release, a árvore e a associação da tag ao merge. O Compose local é o alvo de execução configurado. O teste de produção é não aplicável pelos gatilhos do repositório. [PR #5](https://github.com/allanbatista/kanban-code-agent/pull/5) · [Release v1.0.1](https://github.com/allanbatista/kanban-code-agent/releases/tag/v1.0.1).
