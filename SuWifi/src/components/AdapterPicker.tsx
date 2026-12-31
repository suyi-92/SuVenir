import {useLayoutEffect, useRef} from 'react';
import {Button, Select} from '@sukit/primitives';
import {RefreshCw, Radio} from 'lucide-react';
import type {WindowState} from '../state/model';
import type {Controller} from '../state/controller';
import {ProbeButton, ProbeSummary} from './ManualProbe';
import {formatAdapterName, linkLabel} from '../state/selectors';

export function AdapterPicker({state, actions}: {state: WindowState; actions: Controller}) {
  const refreshTrigger = useRef<HTMLButtonElement | null>(null);
  useLayoutEffect(() => {
    if (state.refreshing || state.reconciling) return;
    const trigger = refreshTrigger.current;
    refreshTrigger.current = null;
    if (trigger?.isConnected && !trigger.disabled && document.activeElement === document.body) {
      trigger.focus({preventScroll: true});
    }
  }, [state.refreshing, state.reconciling]);
  const locked = state.busy || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow;
  return (
    <div className="adapter-picker" role="group" aria-label="无线网卡选择">
      <span className="adapter-label"><Radio size={15} />网卡</span>
      <Select aria-label="无线网卡" size="sm" value={state.selectedAdapter ?? ''} onValueChange={actions.selectAdapter}
        disabled={!state.adapters.length || locked || state.refreshing}
        placeholder={state.refreshing ? '正在读取网卡' : '无可用网卡'}
        options={state.adapters.map(a => ({
          value: a.adapterGuid,
          label: formatAdapterName(a) + ' · ' + (a.offline ? '离线' :
            a.adapterGuid === state.displayedAdapter && (state.link || state.linkError) ?
              linkLabel(state.link, state.linkError) : a.connected ? '已连接' : '未连接'),
          description: state.adapters.length === 1 ? '当前系统仅检测到这一张无线网卡' : undefined,
        }))} />
      <Button className="adapter-refresh" size="sm" icon={<RefreshCw size={14} />} loading={state.refreshing || state.reconciling}
        disabled={locked}
        onClick={event => {
          const trigger = event.currentTarget;
          refreshTrigger.current = !state.externalChange && document.activeElement === trigger ? trigger : null;
          void actions.refresh();
        }}>
        {state.externalChange ? '重新加载' : '刷新'}
      </Button>
      <ProbeButton state={state} onProbe={actions.probe} />
      <ProbeSummary state={state} />
    </div>
  );
}
