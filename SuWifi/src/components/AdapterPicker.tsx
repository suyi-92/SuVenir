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
    <section className="adapter-picker">
      <h2><Radio size={18} />无线网卡</h2>
      <Select aria-label="无线网卡" value={state.selectedAdapter ?? ''} onValueChange={actions.selectAdapter}
        disabled={!state.adapters.length || locked || state.refreshing}
        placeholder={state.refreshing ? '正在读取网卡' : '无可用网卡'}
        options={state.adapters.map(a => ({
          value: a.adapterGuid, label: formatAdapterName(a) + ' · ' + (a.offline ? '离线' :
            a.adapterGuid === state.displayedAdapter && (state.link || state.linkError) ?
              linkLabel(state.link, state.linkError) : a.connected ? '已连接' : '未连接'),
        }))} />
      <Button className="adapter-refresh" icon={<RefreshCw size={15} />} loading={state.refreshing || state.reconciling}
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
    </section>
  );
}
