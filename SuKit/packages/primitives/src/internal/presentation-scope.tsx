import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { ModalScopeContext, modalSelector, openModalSelector } from './modal-scope.ts';

interface PresentationScope {
  active: boolean;
  owners: readonly Set<HTMLElement>[];
}

export const PresentationScopeContext = createContext<PresentationScope>({ active: true, owners: [] });
const portalsByOwner = new WeakMap<HTMLElement, Set<HTMLElement>>();

export function usePresentationScope(active: boolean) {
  const parent = useContext(PresentationScopeContext);
  const portals = useRef(new Set<HTMLElement>());
  const ownerNode = useRef<HTMLElement | null>(null);
  const owners = useMemo(() => [portals.current, ...parent.owners], [parent.owners]);
  const scope = useMemo(() => ({ active: active && parent.active, owners }), [active, parent.active, owners]);
  const bindOwner = useCallback((node: HTMLElement | null) => {
    if (ownerNode.current) portalsByOwner.delete(ownerNode.current);
    ownerNode.current = node;
    if (node) portalsByOwner.set(node, portals.current);
  }, []);
  return { scope, bindOwner };
}

export function ownsPresentationFocus(owner: HTMLElement, active: Element): boolean {
  return owner.contains(active) || Array.from(portalsByOwner.get(owner) ?? []).some((portal) => portal.contains(active));
}

export function useOwnedPortal() {
  const { owners } = useContext(PresentationScopeContext);
  const current = useRef<HTMLElement | null>(null);
  return useCallback((node: HTMLElement | null) => {
    if (current.current) {
      for (const owner of owners) owner.delete(current.current);
    }
    current.current = node;
    if (node) {
      for (const owner of owners) owner.add(node);
    }
  }, [owners]);
}

export function useOwnedOpen(
  requested: boolean,
  onOpenChange: (open: boolean) => void,
  transient = false,
  owner?: RefObject<HTMLElement | null>,
) {
  const { active } = useContext(PresentationScopeContext);
  const modalOwner = useContext(ModalScopeContext);
  const modalNotified = useRef(false);
  const [suppressed, setSuppressed] = useState(false);
  const notified = useRef(false);
  const latest = useRef(onOpenChange);
  latest.current = onOpenChange;
  const live = useRef(active);
  live.current = active;

  const blockedByModal = useCallback(() => {
    if (!transient) return false;
    const dialogs = document.querySelectorAll<HTMLElement>(openModalSelector);
    const top = dialogs.item(dialogs.length - 1);
    return Boolean(top) && top !== modalOwner?.current && !(owner?.current && ownsPresentationFocus(owner.current, top!));
  }, [transient, modalOwner, owner]);

  useLayoutEffect(() => {
    if (!requested) {
      modalNotified.current = false;
      return;
    }
    if (!transient) return;
    const check = () => {
      const surface = owner?.current;
      if (surface) {
        surface.toggleAttribute(
          'data-sk-owned-modal',
          Array.from(document.querySelectorAll<HTMLElement>(modalSelector)).some((modal) => ownsPresentationFocus(surface, modal)),
        );
      }
      if (blockedByModal() && !modalNotified.current) {
        modalNotified.current = true;
        setSuppressed(true);
        latest.current(false);
      }
    };
    check();
    const observer = new MutationObserver(check);
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['aria-modal', 'data-state'],
    });
    return () => observer.disconnect();
  }, [requested, transient, blockedByModal, owner]);

  useLayoutEffect(() => {
    if (!active) {
      if (requested) {
        setSuppressed(true);
        if (!notified.current) {
          notified.current = true;
          latest.current(false);
        }
      }
    } else {
      notified.current = false;
    }
    if (!requested) setSuppressed(false);
  }, [active, requested]);

  const changeOpen = useCallback((next: boolean) => {
    if (next && (!live.current || blockedByModal())) return;
    if (next) {
      modalNotified.current = false;
      setSuppressed(false);
    }
    latest.current(next);
  }, [blockedByModal]);

  const isActive = useCallback(() => live.current, []);
  return { open: requested && active && !suppressed, active, isActive, changeOpen };
}
