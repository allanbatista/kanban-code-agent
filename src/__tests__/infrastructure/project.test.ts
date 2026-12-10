import { describe, expect, it } from 'vitest';
import { createProjectData, updateProjectData } from '../../domain/project.js';

describe('Dados de projeto', () => {
  it('normaliza o cadastro e preserva datas e campos que não foram editados', () => {
    const project = createProjectData({ name: 'Oficina São João', gitUrl: ' git://repo ', devcontainerPath: '.dev\\container.json' }, new Map());
    expect(project).toMatchObject({ slug: 'oficina-sao-joao', gitUrl: 'git://repo', devcontainerPath: '.dev/container.json', defaultBranch: 'main', autoMerge: false });
    const updated = updateProjectData(project, { devcontainerPath: null, defaultBranch: ' develop ' });
    expect(updated).toMatchObject({ createdAt: project.createdAt, slug: project.slug, defaultBranch: 'develop', devcontainerPath: undefined });
  });

  it('cria sufixos únicos inclusive no limite de 80 caracteres', () => {
    const base = 'a'.repeat(80);
    const first = createProjectData({ name: base }, new Map());
    const second = createProjectData({ name: base }, new Map([[first.slug, first]]));
    expect(second.slug).toBe(`${'a'.repeat(78)}-2`);
  });

  it('recusa devcontainer absoluto e traversal tanto na criação quanto na atualização', () => {
    const initial = createProjectData({ name: 'oficina' }, new Map());
    for (const devcontainerPath of ['../outside', '/outside', 'D:\\outside']) {
      expect(() => createProjectData({ name: 'outro', devcontainerPath }, new Map())).toThrow(/devcontainerPath/);
      expect(() => updateProjectData(initial, { devcontainerPath })).toThrow(/devcontainerPath/);
    }
  });
});
