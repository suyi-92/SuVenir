import React from 'react';
import { cx } from '@sukit/primitives';

export interface WorkbenchShellProps extends React.HTMLAttributes<HTMLDivElement> {
  titlebar?: React.ReactNode;
  sidebar?: React.ReactNode;
  sidebarWidth?: number;
  sidebarOpen?: boolean;
  inspector?: React.ReactNode;
  inspectorWidth?: number;
  inspectorOpen?: boolean;
  statusbar?: React.ReactNode;
  children: React.ReactNode;
}

export function WorkbenchShell({
  titlebar,
  sidebar,
  sidebarWidth = 260,
  sidebarOpen = true,
  inspector,
  inspectorWidth = 360,
  inspectorOpen = false,
  statusbar,
  className,
  children,
  ...rest
}: WorkbenchShellProps) {
  return (
    <div className={cx('sk-wb-shell', className)} {...rest}>
      {titlebar ? <div className="sk-wb-titlebar-slot">{titlebar}</div> : null}
      <div className="sk-wb-body">
        {sidebar && sidebarOpen ? (
          <aside className="sk-wb-sidebar" style={{ width: sidebarWidth }}>
            {sidebar}
          </aside>
        ) : null}
        <main className="sk-wb-main">{children}</main>
        {inspector && inspectorOpen ? (
          <aside className="sk-wb-inspector" style={{ width: inspectorWidth }}>
            {inspector}
          </aside>
        ) : null}
      </div>
      {statusbar ? <footer className="sk-wb-statusbar">{statusbar}</footer> : null}
    </div>
  );
}
