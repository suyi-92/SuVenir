import { isTauriRuntime } from './client.ts';

export const EDITABLE_TEXT_SELECTOR =
  'input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="tel"], input[type="password"], input[type="number"], textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

interface ElementLike {
  closest?: (selector: string) => ElementLike | null;
  disabled?: boolean;
}

/**
 * Returns true only when the right-click target is an active text-editing control
 * where native Cut / Copy / Paste / Select All should remain available.
 * All non-editable desktop chrome suppresses WebView2's raw browser menu
 * ("返回 / 刷新 / 另存为 / 打印 / 更多工具").
 */
export function shouldAllowNativeEditingContextMenu(target: unknown): boolean {
  if (!target || typeof target !== 'object') return false;
  const candidate = target as ElementLike;
  if (typeof candidate.closest !== 'function') return false;
  const matched = candidate.closest(EDITABLE_TEXT_SELECTOR);
  if (!matched) return false;
  if (matched.disabled === true) return false;
  return true;
}

export function installDesktopContextMenuGuard(doc: Document = document): () => void {
  const onContextMenu = (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    if (!shouldAllowNativeEditingContextMenu(event.target)) {
      event.preventDefault();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isTauriRuntime()) return;
    const key = event.key.toLowerCase();
    const ctrlOrMeta = event.ctrlKey || event.metaKey;
    // Block accidental WebView2 browser reload, print, and history navigation in native desktop windows
    if (
      event.key === 'F5' ||
      (ctrlOrMeta && (key === 'r' || key === 'p' || key === 'u')) ||
      (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
    ) {
      event.preventDefault();
    }
  };

  doc.addEventListener('contextmenu', onContextMenu);
  doc.addEventListener('keydown', onKeyDown);
  return () => {
    doc.removeEventListener('contextmenu', onContextMenu);
    doc.removeEventListener('keydown', onKeyDown);
  };
}
