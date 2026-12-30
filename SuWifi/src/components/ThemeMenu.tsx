import {Button, Popover, SegmentedControl, ThemePicker} from '@sukit/primitives';
import type {CloseAction} from '../runtime/contracts';
import {ChevronDown, Palette} from 'lucide-react';

export function ThemeMenu({closeAction, onChange}: {closeAction: CloseAction; onChange?: (value: CloseAction) => void}) {
  return (
    <Popover align="end" className="theme-menu" trigger={
      <Button variant="ghost" icon={<Palette size={16} />} trailingIcon={<ChevronDown size={14} />}>主题</Button>
    }>
      <ThemePicker />
      {onChange && <div className="close-preference">
        <span>关闭按钮（×）</span>
        <SegmentedControl<CloseAction> label="关闭按钮（×）" value={closeAction} onValueChange={onChange}
          options={[{value: 'tray', label: '最小化到托盘'}, {value: 'exit', label: '直接退出'}]} />
      </div>}
    </Popover>
  );
}
