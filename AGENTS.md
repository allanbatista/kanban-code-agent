# Kanban Code Agent

## Propósito

O **Kanban Code Agent** é uma plataforma de orquestração multi-agent para
trabalho de engenharia de software. O usuário cria uma *task* em um quadro
kanban web; um agente **Manager** recebe a task, a decompõe em subtasks e as
delega a agentes especializados — Produto, Architecture, Engineer,
CodeReviewer, QA e Generic — cada um executado sobre o SDK
`@earendil-works/pi-coding-agent` (Pi). O objetivo é deixar o usuário **criar,
delegar e observar todo o processo até a entrega** da task concluída, sem
acompanhar manualmente cada passo.

O sistema é **event-driven** e **event-sourced**. O histórico append-only de
`swarm_events` no **PostgreSQL 17 ou superior** é a fonte da verdade. O replay
reconstrói as projeções desde o último snapshot ou desde o primeiro evento.
O PostgreSQL também guarda configurações, continuidade e bytes de anexos e
artefatos. Git, os workspaces dos agentes e a autenticação nativa do Codex
usam o sistema de arquivos durante a execução.

As tasks seguem um ciclo de vida explícito
(`PENDING → QUEUED → RUNNING → WAITING → COMPLETED | FAILED | CANCELLED`),
com *wait groups* (`WAIT_ALL` e `ON_DEMAND`) para dependências entre subtasks,
retry com escalonamento automático de modelo/effort, e budget tracking de
tokens e custo por run. O **WorkerPool** controla concorrência, timeout e
cancelamento.

A interface web é um **kanban em tempo real** (React + Vite + shadcn/ui) que
atualiza via WebSocket (com fallback SSE), exibindo o board por status, o
detalhe da task (chat streaming, workflow de dependências, histórico, summary),
projetos e configurações.

O código segue **Clean Architecture em 3 camadas mais um entry point de CLI**:

- **Domain** (`src/domain/`) — entidades e eventos puros, sem dependências
  externas (Task, Agent, Run, SwarmEvent, WaitGroup, IDs).
- **Application** (`src/application/`) — casos de uso e orquestração com
  inversão de dependência (Orquestrator, Scheduler, WorkerPool, PiClient,
  PromptBuilder, DecisionParser, BudgetTracker).
- **Infrastructure** (`src/infrastructure/`) — adaptadores concretos de
  persistência, filesystem, rede e logging (PostgresDatabase, EventStore,
  SnapshotStore, TaskStore, SettingsStore, TaskWorkspace, PathSandbox, Logger, Config, API
  Fastify HTTP/WS/SSE).
- **CLI** (`src/cli/`) — entry points: modo `server` (API + UI) e modo `run`
  (task única).

Em resumo: um orquestrador resiliente que transforma um pedido em linguagem
natural numa árvore de subtasks executadas por agentes de IA, com observação
em tempo real e trilha de auditoria completa.

## Proof of Concept

Para a prova de conceito foi implementado uma arquitetura totalmente event driven em `./poc/index.ts` e a base do layout em `./poc/layout`.

## Documentação

- usage documentation: ./docs/usage/
- software documentation: ./docs/software/

## Rules

- Convention over configuration
- Utilize padroes de projeto, solid e event-driven.
- Sempre priorize consistência e resiliencia
- Utilize Stack node
- Tudo precisa ser auditável e rastreável
- Persista o estado durável do produto no PostgreSQL. Confirme o evento e seus efeitos na mesma transação antes de atualizar o quadro. Use PostgreSQL real com um schema isolado para validar a persistência.
- Configurações podem ser feitas via file ou envvar, sempre priorizando a envvar.
- Siga os guidelines de codificação em ./docs/software/CODE_GUIDELINE.md
- Utilize o graphify desde o começo. após grandes alterações, atualize o graphify com `graphify update`
