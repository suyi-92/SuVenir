import {useEffect, useRef} from 'react';
import {Button, Popover, ThemePicker} from '@sukit/primitives';
import {useTheme} from '@sukit/tokens';
import {ChevronDown, Palette} from 'lucide-react';
import type {Controller} from '../state/controller';

export function ThemeMenu({actions}: {actions: Controller}) {
  const {preset, mode} = useTheme();
  const previous = useRef({preset, mode});
  useEffect(() => {
    if (previous.current.preset === preset && previous.current.mode === mode) return;
    previous.current = {preset, mode};
    actions.saveTheme(previous.current);
  }, [actions, preset, mode]);
  return (
    <Popover align="end" className="theme-menu" trigger={
      <Button variant="ghost" icon={<Palette size={16} />} trailingIcon={<ChevronDown size={14} />}>主题</Button>
    }>
      <ThemePicker />
    </Popover>
  );
}
