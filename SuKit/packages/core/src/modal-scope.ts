import {createContext,type RefObject} from 'react';

// A Popover also has role="dialog", but is deliberately outside this boundary.
export const modalSelector=':is([role="dialog"],[role="alertdialog"])[aria-modal="true"]';
export const openModalSelector=`${modalSelector}[data-state="open"]`;
export const closedModalSelector=`${modalSelector}[data-state="closed"]`;
export const ModalScopeContext=createContext<RefObject<HTMLDivElement|null>|null>(null);
