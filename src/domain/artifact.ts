// Tipos que a aplicação pode servir diretamente no navegador.
const CONTENT_TYPES: Record<string, string> = {
  markdown: 'text/markdown; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  mdx: 'text/markdown; charset=utf-8',
  json: 'application/json; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  csv: 'text/csv; charset=utf-8',
  pdf: 'application/pdf',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
};

export function extensionOf(fileName: string): string {
  const index = fileName.lastIndexOf('.');
  return index >= 0 ? fileName.slice(index + 1).toLowerCase() : '';
}

export function artifactContentType(fileType: string | undefined, fileName: string): string | undefined {
  return CONTENT_TYPES[(fileType ?? '').toLowerCase()] ?? CONTENT_TYPES[extensionOf(fileName)];
}
