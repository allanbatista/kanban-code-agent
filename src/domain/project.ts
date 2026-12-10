export interface ProjectData {
  slug: string;
  name: string;
  description: string;
  gitUrl?: string;
  defaultBranch: string;
  autoMerge: boolean;
  // Caminho relativo do devcontainer.json dentro do repo do projeto (ex.: ".devcontainer/devcontainer.json").
  devcontainerPath?: string;
  createdAt: string;
  updatedAt: string;
}

export interface CreateProjectInput {
  name: string;
  slug?: string;
  description?: string;
  gitUrl?: string;
  defaultBranch?: string;
  autoMerge?: boolean;
  devcontainerPath?: string;
}

export interface UpdateProjectInput {
  name?: string;
  description?: string;
  gitUrl?: string;
  defaultBranch?: string;
  autoMerge?: boolean;
  devcontainerPath?: string | null;
}

export function createProjectData(input: CreateProjectInput, existing: ReadonlyMap<string, ProjectData>): ProjectData {
  const base = slugifyProjectSlug(input.slug ?? input.name);
  let slug = base;
  let suffix = 2;
  while (existing.has(slug)) {
    const ending = `-${suffix++}`;
    slug = base.slice(0, 80 - ending.length) + ending;
  }
  const now = new Date().toISOString();
  return {
    slug,
    name: input.name,
    description: input.description ?? '',
    gitUrl: normalizeOptionalString(input.gitUrl),
    defaultBranch: normalizeRequiredString(input.defaultBranch, 'main'),
    autoMerge: input.autoMerge ?? false,
    devcontainerPath: normalizeDevcontainerPath(input.devcontainerPath),
    createdAt: now,
    updatedAt: now,
  };
}

export function updateProjectData(existing: ProjectData, input: UpdateProjectInput): ProjectData {
  return {
    ...existing,
    name: input.name ?? existing.name,
    description: input.description ?? existing.description,
    gitUrl: 'gitUrl' in input ? normalizeOptionalString(input.gitUrl) : existing.gitUrl,
    defaultBranch: normalizeRequiredString(input.defaultBranch, existing.defaultBranch),
    autoMerge: input.autoMerge ?? existing.autoMerge,
    devcontainerPath:
      'devcontainerPath' in input
        ? normalizeDevcontainerPath(input.devcontainerPath ?? undefined)
        : existing.devcontainerPath,
    updatedAt: new Date().toISOString(),
  };
}

export function slugifyProjectSlug(value: string): string {
  const slug = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'project';
}

function normalizeOptionalString(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

function normalizeRequiredString(value: string | undefined, fallback: string): string {
  return normalizeOptionalString(value) ?? fallback;
}

// O devcontainer deve ficar dentro do repositório do projeto.
function normalizeDevcontainerPath(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  if (!trimmed) return undefined;
  const normalized = trimmed.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Invalid devcontainerPath (must be relative): ${trimmed}`);
  }
  if (normalized.split('/').some((seg) => seg === '..')) {
    throw new Error(`Invalid devcontainerPath (path traversal): ${trimmed}`);
  }
  return normalized;
}
