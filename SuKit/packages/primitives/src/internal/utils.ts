import React from 'react';

export function cx(...values: Array<string | false | null | undefined>): string {
  return values.filter(Boolean).join(' ');
}

export function mergeRefs<T>(
  ...refs: Array<React.Ref<T> | undefined>
): React.RefCallback<T> {
  return (node: T | null) => {
    for (const ref of refs) {
      if (!ref) continue;
      if (typeof ref === 'function') {
        ref(node);
      } else {
        (ref as React.MutableRefObject<T | null>).current = node;
      }
    }
  };
}

export function composeHandlers<E>(
  first?: (event: E) => void,
  second?: (event: E) => void,
) {
  return (event: E) => {
    first?.(event);
    second?.(event);
  };
}

export interface SlotProps extends React.HTMLAttributes<HTMLElement> {
  children?: React.ReactNode;
}

export const Slot = React.forwardRef<HTMLElement, SlotProps>(function Slot(
  { children, className, style, ...rest },
  forwardedRef,
) {
  if (!React.isValidElement(children)) {
    return null;
  }
  const child = children as React.ReactElement<Record<string, unknown> & { ref?: React.Ref<HTMLElement> }>;
  const childProps = child.props ?? {};
  const mergedProps: Record<string, unknown> = {
    ...rest,
    ...childProps,
    className: cx(className, childProps.className as string | undefined),
    style:
      style || childProps.style
        ? { ...(style ?? {}), ...((childProps.style as React.CSSProperties) ?? {}) }
        : undefined,
    ref: mergeRefs(forwardedRef, childProps.ref),
  };

  for (const key of Object.keys(rest)) {
    if (key.startsWith('on') && typeof (rest as Record<string, unknown>)[key] === 'function' && typeof childProps[key] === 'function') {
      const slotFn = (rest as Record<string, (e: unknown) => void>)[key];
      const childFn = childProps[key] as (e: unknown) => void;
      mergedProps[key] = (e: unknown) => {
        childFn(e);
        slotFn(e);
      };
    }
  }

  return React.cloneElement(child, mergedProps);
});

export function isImeComposingEvent(event: KeyboardEvent | React.KeyboardEvent): boolean {
  const native = 'nativeEvent' in event ? event.nativeEvent : event;
  return Boolean(native.isComposing || native.keyCode === 229);
}
