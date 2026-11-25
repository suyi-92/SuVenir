import { useCallback, useLayoutEffect, useRef, type SyntheticEvent } from 'react';

export function useExitPresentation<T>(open: boolean, value: T) {
  const lastOpen = useRef(value);
  const current = useRef({ open, value });
  current.current = { open, value };
  useLayoutEffect(() => {
    if (open) lastOpen.current = value;
  });
  const release = useCallback(() => {
    if (!current.current.open) lastOpen.current = current.current.value;
  }, []);
  const blockClosed = useCallback((event: SyntheticEvent) => {
    if (!current.current.open) {
      event.preventDefault();
      event.stopPropagation();
    }
  }, []);
  return { shown: open ? value : lastOpen.current, release, blockClosed };
}
