/**
 * Normalizes a workspace path consistently with the Rust runtime (`history::normalize_workspace_path_display`):
 * 1. Strips Windows extended-length prefixes (`\\?\UNC\` -> `\\`, `\\?\` -> `""`)
 * 2. Unifies separators to `\` and collapses duplicate backslashes outside leading UNC `\\`
 * 3. Strips trailing backslashes while preserving drive roots such as `D:\`
 */
export function normalizeWorkspaceDisplayPath(raw: string | null | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return '';

  let withoutVerbatim = trimmed;
  if (/^\\\\\?\\unc\\/i.test(trimmed) || /^\/\/\?\/unc\//i.test(trimmed)) {
    withoutVerbatim = `\\\\${trimmed.slice(8)}`;
  } else if (trimmed.startsWith('\\\\?\\') || trimmed.startsWith('//?/')) {
    withoutVerbatim = trimmed.slice(4);
  }

  const unified = withoutVerbatim.replace(/\//g, '\\');
  const isUnc = unified.startsWith('\\\\');
  const body = isUnc ? unified.replace(/^\\+/, '') : unified;
  const collapsedBody = body.replace(/\\{2,}/g, '\\');
  let out = isUnc ? `\\\\${collapsedBody}` : collapsedBody;

  while (out.endsWith('\\')) {
    if (/^[a-zA-Z]:\\$/.test(out) || out === '\\' || out === '\\\\') {
      break;
    }
    out = out.slice(0, -1);
  }
  return out;
}

export function normalizeWorkspaceKey(raw: string | null | undefined): string | null {
  const display = normalizeWorkspaceDisplayPath(raw);
  return display ? display.toLowerCase() : null;
}

export function formatWorkspaceShortLabel(rawPath: string): string {
  const display = normalizeWorkspaceDisplayPath(rawPath);
  if (!display) return rawPath;
  if (/^[a-zA-Z]:\\$/.test(display)) return display;
  const parts = display.split('\\').filter(Boolean);
  return parts[parts.length - 1] ?? display;
}
