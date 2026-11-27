import React from 'react';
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
        <button
          key={c.key}
          type="button"
          role="radio"
          aria-checked={value === c.key}
          aria-label={c.label}
          title={c.label}
          data-active={value === c.key ? 'true' : undefined}
          className="sm-color-dot"
          style={{ backgroundColor: c.swatch }}
          onClick={() => onChange(c.key)}
        />
      ))}
    </div>
  );
}
