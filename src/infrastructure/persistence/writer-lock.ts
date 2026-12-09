import { closeSync, constants, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { tryLock } from 'fs-native-extensions';
import type { PathSandbox } from '../filesystem/sandbox.js';

/** O kernel libera o bloqueio ao fechar o descritor, inclusive após SIGKILL. */
export function acquireWriter(sandbox: PathSandbox): () => void {
  const path = sandbox.resolve('.swarm/writer.lock');
  mkdirSync(dirname(path), { recursive: true });
  const fd = openSync(path, constants.O_RDWR | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0), 0o600);
  try {
    if (!tryLock(fd)) throw new Error('Diretório de dados já possui um escritor ativo: ' + sandbox.getBaseDir());
  } catch (error) {
    closeSync(fd);
    throw error;
  }
  // O arquivo mantém o mesmo inode entre escritores. Apagá-lo permitiria dois locks.
  return () => closeSync(fd);
}
