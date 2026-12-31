export const EDITABLE_TEXT_SELECTOR =
  'input:not([type]), input[type="text"], input[type="search"], input[type="url"], input[type="email"], input[type="tel"], input[type="password"], input[type="number"], textarea, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"]';

interface ElementLike {
  closest?: (selector: string) => ElementLike | null;
  disabled?: boolean;
  readOnly?: boolean;
}

/**
 * Returns true only when the right-click target is an enabled text-editing control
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

export function installDesktopContextMenuGuard(
  doc: Document = document,
  isNativeDesktop: () => boolean = () => false,
): () => void {
  const onContextMenu = (event: MouseEvent) => {
    if (event.defaultPrevented) return;
    if (!shouldAllowNativeEditingContextMenu(event.target)) {
      event.preventDefault();
    }
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!isNativeDesktop()) return;
    const key = event.key.toLowerCase();
    const ctrlOrMeta = event.ctrlKey || event.metaKey;
    if (
      event.key === 'F5'
      || (ctrlOrMeta && (key === 'r' || key === 'p' || key === 'u'))
      || (event.altKey && (event.key === 'ArrowLeft' || event.key === 'ArrowRight'))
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

export function copyToClipboard(text: string): void {
  if (!text || typeof document === 'undefined') return;
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    void navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
    return;
  }
  fallbackCopy(text);
}

function fallbackCopy(text: string): void {
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.cssText = 'position:fixed;left:-9999px;top:-9999px;opacity:0;pointer-events:none';
    document.body.append(area);
    area.select();
    document.execCommand('copy');
    area.remove();
  } catch {
    // ignore clipboard restrictions
  }
}
