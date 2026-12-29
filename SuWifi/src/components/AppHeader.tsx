import {Button} from '@sukit/primitives';
import {FileText, SlidersHorizontal, Wifi} from 'lucide-react';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {ready} from '../state/selectors';
import {ThemeMenu} from './ThemeMenu';

export function AppHeader({state, actions}: {state: WindowState; actions: Controller}) {
  return (
    <header className="app-header">
      <div className="brand">
        <span className="brand-icon"><Wifi size={22} /></span>
        <h1>SuWifi</h1><span>WLAN 守护</span>
      </div>
      <div className="header-tools">
        <Button variant="ghost" icon={<FileText size={16} />} disabled={state.busy}
          onClick={() => actions.diagnostics()}>查看日志</Button>
        <Button variant="ghost" icon={<SlidersHorizontal size={16} />} disabled={!ready(state)}
          onClick={actions.editAdvanced}>高级参数</Button>
        <ThemeMenu actions={actions} />
      </div>
    </header>
  );
}
