import {Button, Select} from '@sukit/primitives';
import {RefreshCw, Radio} from 'lucide-react';
import type {WindowState} from '../state/model';
import type {Controller} from '../state/controller';

export function AdapterPicker({state, actions}: {state: WindowState; actions: Controller}) {
  return (
    <section className="adapter-picker">
      <h2><Radio size={18} />无线网卡</h2>
      <Select aria-label="无线网卡" value={state.selectedAdapter ?? ''} onValueChange={actions.selectAdapter}
        disabled={!state.adapters.length || state.busy || state.refreshing}
        placeholder={state.refreshing ? '正在读取网卡' : '无可用网卡'}
        options={state.adapters.map(a => ({
          value: a.adapterGuid, label: a.name + ' · ' + (a.offline ? '离线' :
            a.adapterGuid === state.displayedAdapter && state.linkError ? '状态未知' : a.connected ? '已连接' : '未连接'),
        }))} />
      <Button icon={<RefreshCw size={15} />} onClick={actions.refresh} loading={state.refreshing} disabled={state.busy}>
        {state.externalChange ? '重新加载' : '刷新'}
      </Button>
    </section>
  );
}
