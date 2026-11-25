import React from 'react';
import { cx } from '@sukit/primitives';

export interface ComposerCardProps extends React.HTMLAttributes<HTMLDivElement> {
  header?: React.ReactNode;
  footerLeft?: React.ReactNode;
  footerRight?: React.ReactNode;
  focused?: boolean;
  disabled?: boolean;
  children: React.ReactNode;
}

export const ComposerCard = React.forwardRef<HTMLDivElement, ComposerCardProps>(function ComposerCard(
  { header, footerLeft, footerRight, focused, disabled, className, children, ...rest },
  ref,
) {
  return (
    <div
      ref={ref}
      data-focused={focused ? 'true' : undefined}
      data-disabled={disabled ? 'true' : undefined}
      className={cx('sk-composer', className)}
      {...rest}
    >
      {header ? <div className="sk-composer-header">{header}</div> : null}
      <div className="sk-composer-editor">{children}</div>
      {footerLeft || footerRight ? (
        <div className="sk-composer-footer">
          <div className="sk-composer-tools">{footerLeft}</div>
          <div className="sk-composer-actions">{footerRight}</div>
        </div>
      ) : null}
    </div>
  );
});
