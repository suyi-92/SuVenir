export interface ComposerKeyInput {
  key: string;
  shiftKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  metaKey: boolean;
  isComposing: boolean;
  keyCode?: number;
  composingTracked: boolean;
}

export function isImeComposing(input: {
  isComposing: boolean;
  keyCode?: number;
  composingTracked: boolean;
}): boolean {
  return Boolean(input.composingTracked || input.isComposing || input.keyCode === 229);
}

export function shouldSubmitComposerKey(input: ComposerKeyInput): boolean {
  if (input.key !== 'Enter') {
    return false;
  }
  if (input.shiftKey || input.ctrlKey || input.altKey || input.metaKey) {
    return false;
  }
  if (isImeComposing(input)) {
    return false;
  }
  return true;
}
