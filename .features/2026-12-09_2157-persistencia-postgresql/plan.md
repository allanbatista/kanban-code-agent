# Plano de execução da persistência PostgreSQL

Status: done
Created: 2026-12-09 23:59 UTC
Updated: 2026-12-10 00:32 UTC
Review: approved
Review method: independent
Review evidence: Candidato 23c9611bb9ef66a4531514e4a2ecbcb023871ea7ad3554f2a92833b9aae2f768, aprovado em 2026-12-10 00:05 UTC. O parecer independente aceitou V1–V13 e as três correções substantivas da rodada 1. JEV gen-dec-1796861041-glI6FELSkFS8KS5WgML1 (typesafe/jev-1.13-20260917, custo USD 0.001254666, faixa favorável ≥0,90 e desfavorável ≤0,10): plan_cobertura=0.86, plan_sequencia=0.77, plan_economia=0.77, valid_fluxos=0.69, valid_asserts=0.86, valid_ferramentas=0.88, valid_transicao=0.93, valid_operacao=0.95, consistencia=0.88. Entrada e resposta em /tmp/codex-evidence-cN0NYT/review/plan-23c9611bb9ef-{request,response}.json.
Workflow profile: full
Execution mode: delegated
Correction budget: none

## Objetivo e autorização

Entregar PostgreSQL como armazenamento do serviço e da CLI. Uma instalação começa vazia e mantém o trabalho novo entre reinícios. Os arquivos anteriores ficam intactos mesmo com colisão de IDs e slugs. Entregar também o Compose de desenvolvimento, os testes automáticos de PR pronto e `master` e a publicação autorizada no GitHub. O alvo de execução da aplicação é o Compose local. As decisões de produto C1–C3 e os contratos técnicos constam na [especificação](./spec.md) e na [arquitetura](./arch.md).

## Preflight e contratos

- Base de comparação da instalação anterior `de1c9a2`. A revisão integrada `1f4216c` é a referência da UI e das portas do gate. A suíte de navegador roda os arquivos `web/e2e/*.test.mjs` em série. O Compose permite `SWARM_PORT=0` e `POSTGRES_PORT=0` e divulga as portas alocadas por `docker compose port`. Branch principal desta entrega `plan/persistencia-postgresql`. Há mudanças concorrentes dos lotes identificados abaixo. Os produtores mantêm a propriedade de seus arquivos até o handoff ao integrador. A raiz preserva alterações parciais e registra o SHA por parte entregue.
- Especificação e arquitetura estão `ready`, com revisão independente aprovada. A regra local, o guia de código, o grafo da base e os pontos de entrada foram conferidos. Referências de descoberta em D1–D14 e A1–A6. O desenho de UX separado foi dispensado, pois as telas e rotas de consumo já existem.
- O contrato comum estabelece uma URL selecionada por precedência, um `pg.Client` por escritor, lock de sessão por banco/schema, confirmação conjunta de evento e efeitos, snapshot derivável e local de execução identificado por UUID. O PostgreSQL guarda o conteúdo do produto. A UI consome as rotas existentes e o worker recebe arquivos apropriados ao seu `cwd`. As chaves de Settings são de acesso restrito.
- Procedimento, critérios mensuráveis, regressões, reuso e estado de cada prova estão em [validation.md](./validation.md). A revisão documental do par foi aprovada em 10/12 às 00:05 UTC. O trabalho funcional iniciado e as provas da base têm registros próprios.

## Impact Map

| Superfície e critério | Mudança necessária e risco demonstrado | Fontes e arquivos | Lote e prova |
| --- | --- | --- | --- |
| CLI, configuração e exclusividade · R1/AC1a–b, R4/AC4a–b | Selecionar URL, abrir uma sessão por proprietário, fazer bootstrap e replay antes do uso. Colisão de escritor ou desconexão durante o commit exige falha observável e sucessor íntegro. | A1, A2. `src/infrastructure/config.ts`, `src/infrastructure/persistence/{postgres-database,postgres-session,event-store}.ts`, fábrica/CLI. | T1, T2, T4 · V1, V4 |
| Tarefas, replay, projetos, relatórios e streams · R2/AC2, R3/AC3a–c, R5/AC5, R8/AC8 | Registrar histórico e efeitos atomicamente, reconstituir chat, consumo e contadores. Arquivar a família conserva seu conteúdo. Cursor e filtros preservam a filha direta. | A1–A3. `src/application/{orquestrator,task-history}.ts`, `src/domain/project.ts`, stores e `src/infrastructure/api/`. | T1, T2, T4 · V2, V3, V5, V8 |
| Settings e provedores · R6/AC6 | Compartilhar Settings entre rota e execução, preservar máscara e resolver credencial por run, inclusive em Docker. | A3. `settings-store.ts`, `routes/settings.ts`, `orquestrator-factory.ts`, `pi-runner.ts`, `worker-supervisor.ts`. | T1, T2, T4 · V6 |
| Binários, cwd, ferramentas e CLI · R7/AC7a–c, R9/AC9 | Associar bytes ao evento e atualizar mesmo nome com conteúdo diferente. Materializar insumos e resultados visíveis ao próprio worker. A base forneceu referência ilegível no cwd. | A4. `task-store.ts`, `task-workspace.ts`, `routes/tasks.ts`, `orquestrator.ts`, supervisão/CLI. | T1, T2, T4 · V7, V9 |
| Primeira inicialização e trabalho legado · R10/AC10a–b | Ignorar arquivos legados, iniciar com defaults e isolar workspace, mirror e recursos por instalação. IDs e slugs voltam a existir no banco novo. | A2, A4, A5. Bootstrap, projeção de projeto, `task-workspace.ts` e supervisor. | T1, T2, T4 · V10 |
| GitHub Actions, Compose e desenvolvimento · R11/AC11, R12/AC12 | Criar workflow e reutilizar a imagem existente. Banco local com volume, credenciais locais e portas isoláveis. Compose anterior só subia o serviço web. | A6, C2, C3. `.github/workflows/tests.yml`, `docker-compose.yml`, `Dockerfile`, `.env.example`, `docs/usage/README.md`. | T3, T4, T5 · V11, V12, V13 |

## Lotes, responsabilidades e dependências

| Lote, estado e responsável | Escrita exclusiva durante o lote | Dependência e resultado para o próximo responsável |
| --- | --- | --- |
| **T0. Descoberta e contrato** · concluído · raiz e autores de spec/arch | Artefatos da feature e evidência externa. | Base, origem representativa, inventário dos consumidores e decisões aprovados. Habilita T1–T3. |
| **T1. Persistência** · concluído · `produtor_dados_postgres_a01`, checkout `impl/postgres-dados` | `src/infrastructure/persistence/`, `src/domain/project.ts`, `package.json`, `pnpm-lock.yaml`, helper `src/__tests__/_helpers/postgres.ts` e testes focados de stores/projeto. | Entregar stores, driver `pg`/ponte `synckit`, DDL das seis relações, lock, transações e fechamento. Substituir os stores de arquivos e o lock local no fluxo de aplicação. A referência de T2 é o contrato aprovado da arquitetura. V1–V7. |
| **T2. Orquestração e consumidores** · concluído · `produtor_runtime_pg_a01` no checkout principal da feature | `src/application/`, `src/cli/`, `src/infrastructure/{api,filesystem,process,security}/` e ligação de exports/configuração. Usar o `project.ts` e os stores entregues por T1. | Preparação paralela a T1 e T3. Integrar a sessão, publicar apenas operações confirmadas, recuperar estado/esperas, servir artefatos e manter o `cwd` por instalação nos dois modos. Prova conjunta depende de T1. V1–V10. |
| **T3. Desenvolvimento e CI** · concluído · `produtor_compose_ci_a01`, checkout `impl/postgres-ci` | Workflow, Compose, Dockerfile quando necessário, exemplo de ambiente e guia de uso. | Pode avançar sob o contrato `SWARM_DATABASE_URL`. Entregar os gatilhos e o ambiente local. A prova definitiva da aplicação em PostgreSQL depende de T1/T2. V11, V12. |
| **T4. Integração, regressões e aceite** · concluído · raiz coordena produtores e designa validador independente | Após handoff de T1–T3, atualizar regressões de aplicação, API, CLI, workers e navegador e os guias que ainda descrevem filesystem como banco. Atribuir os arquivos de teste restantes uma vez antes da edição. A raiz concentra a integração na branch da entrega. | Reunir os três lotes e conferir todos os usos. Os produtores reproduzem os fluxos e corrigem em seu escopo. Após estabilização, o validador que não implementou o lote confronta PR draft, diff, SHA e provas de V1–V10, V12 e da parte local de V11. Os checks remotos têm seus próprios marcos em T5. |
| **T5. Publicação** · concluído · raiz e revisor independente | Metadados do PR draft, prova sanitizada, promoção, merge e GitHub Release conforme autorização. | Antes de ready, conferir o gate local do candidato estável, inclusive a parte local de V11. Promover o PR e exigir o check remoto do PR aprovado antes do merge. Após o merge, exigir o check do push à `master` aprovado antes de publicar a GitHub Release no commit integrado. V11 remoto e V13. |

A ordem é `T0 → {T1, T2, T3} → T4 → T5`. As provas conjuntas do runtime e o smoke de Compose exigem os contratos de T1/T2 integrados. O revisor reabre o PR remoto e confere a prova publicada contra o head. Mudança de código após ready retorna o PR a draft até o novo gate.

## Dimensionamento e orçamento

| Frente | Produto/configuração | Testes | Preparo e escopo |
| --- | --- | --- | --- |
| T1 | 7–10 arquivos, 400–800 linhas | 4–7 arquivos, 170–360 linhas | Duas dependências Node, um helper de schema e seis relações da mesma instalação. |
| T2 | 8–14 arquivos, 450–900 linhas | 5–10 arquivos, 190–450 linhas | Um componente de workspace. Reutilizar runners, APIs e ferramentas já existentes. |
| T3 | 3–5 arquivos, 70–170 linhas | Reutiliza três comandos de teste | Um workflow e um serviço PostgreSQL no Compose existente. |
| T4/T5 | 1–4 guias e ajustes de integração, 40–130 linhas | 5–10 arquivos, 140–390 linhas | Reusar servidor, navegador, PostgreSQL e sondas isolados. Publicação pelo fluxo do repositório. |

Estimativa total antes da integração final, aproximadamente 960–2.000 linhas de produto/configuração e 500–1.200 de testes. A revisão de tamanho considerou as seis relações internas, a thread/driver, o serviço de desenvolvimento e o workflow. Os registros seguem os seis consumidores da arquitetura. Concentrar o histórico e usar uma projeção de projeto evita duplicação. Reusar as suítes e a imagem existentes atende C1–C3. O preparo e as evidências brutas ficam fora do Git.

Sem limite explícito de tempo, custo ou rodadas. A cada três rodadas corretivas por fase, diagnosticar a causa e ajustar a abordagem. Há três rodadas documentais únicas, uma na especificação, uma na arquitetura e uma no par plano/validação. Nenhuma rejeição independente de execução registrada neste checkpoint.

| Fase | Tempo UTC observado | Evidência ou estado |
| --- | --- | --- |
| Especificação e clarificação | 09/12 21:58:15–22:03:06, 4 min 51 s. Resposta do usuário 23:37. Retomada 1 min 27 s, correção 1 min 11 s e revisão até 23:46. | Revisão e inputs em spec.md. O intervalo de espera pelo usuário é separado. |
| Dados, runtime, CI e transição | Evidências registradas em paralelo a partir de 23:39. Dados focados 23:56, runtime nos dois modos 23:56. | Execução e conferência final em curso. O tempo dessas frentes não se soma como duração transcorrida. |
| Arquitetura | Aprovada 23:56 em 09/12, uma rodada. | Revisão e inputs em arch.md. |
| Plano e roteiro | Início 23:56:27 em 09/12, autoria conjunta. Retorno do revisor em 10/12. | Primeira rodada corretiva em 10/12. Nova conferência do par e gate final pendentes. |

## Retomada registrada antes do gate

1. Incorporar os commits coesos de T1–T3 sem sobrepor arquivos ainda em uso. Identificar o candidato integrado e relacionar as provas anteriores ao SHA/diff dos respectivos produtores.
2. Fechar a cobertura faltante e adaptar regressões que ainda esperem JSONL, snapshots em disco ou lock de arquivo. Dedicar a prova prática à entrada real, em seguida rodar as regressões focadas e a conferência independente.
3. Manter o PR draft com a prova acessível. A validação final, os comandos do consumidor, o estado do Compose e a release integram o aceite. Nenhuma decisão de produto está pendente.


## Entrega concluída

T0–T4 atingiram os critérios V1–V10 e V12. T5 cumpriu V11 e V13 na sequência de revisão do PR draft, gate local do workflow, promoção a pronto, CI aprovado, squash, tag anotada, CI da master aprovado e Release publicada. A branch de trabalho continha a interface da master 1f4216c. O commit integrado tem a mesma árvore do candidato 1d23628. Uma rodada de revisão de código reproduziu e corrigiu duas diferenças de estado e acrescentou dois cenários que faltavam no repositório. Evidências operacionais e links finais constam em [validação](./validation.md#confirmação-remota).
