import React from 'react';
import { Tooltip } from '@sukit/primitives';
import { NOTE_COLORS, type NoteColor } from '../types.ts';

export interface ColorPickerRowProps {
  value: NoteColor;
  onChange: (next: NoteColor) => void;
  ariaLabel?: string;
}

export function ColorPickerRow({
  value,
  onChange,
  ariaLabel = '便签纸色选择',
}: ColorPickerRowProps) {
  return (
    <div className="sm-color-row" role="radiogroup" aria-label={ariaLabel}>
      {NOTE_COLORS.map((c) => (
        <Tooltip key={c.key} content={c.label} side="top" sideOffset={5}>
          <button
            type="button"
            role="radio"
            aria-checked={value === c.key}
            aria-label={c.label}
            data-active={value === c.key ? 'true' : undefined}
            className="sm-color-dot"
            style={{ backgroundColor: c.swatch }}
            onClick={() => onChange(c.key)}
          />
        </Tooltip>
      ))}
    </div>
  );
}
