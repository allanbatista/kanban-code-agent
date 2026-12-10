import { pathToFileURL } from 'node:url';
import { join } from 'node:path';

const source = (path) => import(pathToFileURL(join(process.env.KCA_TEST_SOURCE, path)).href);
const { RoutingAgentClient } = await source('src/cli/orquestrator-factory.ts');
const { EventStore } = await source('src/infrastructure/persistence/event-store.ts');
RoutingAgentClient.prototype.generateTitle = async (message) => message;
RoutingAgentClient.prototype.run = async () => ({
  output: JSON.stringify({ status: 'completed', messages: [{ type: 'text', text: 'Revisão da tarefa local' }] }),
  stats: {},
});
if (process.env.KCA_TEST_STOP_EVENT) {
  const append = EventStore.prototype.append;
  EventStore.prototype.append = function (records, effects) {
    const result = append.call(this, records, effects);
    const batch = Array.isArray(records) ? records : [records];
    if (batch.some((event) => event.type === process.env.KCA_TEST_STOP_EVENT)) process.kill(process.pid, 'SIGKILL');
    return result;
  };
}
