import {Activity, AlertTriangle, ShieldCheck} from 'lucide-react';
import {accountLabel, targetLabel} from '../domain/status';
import type {Controller} from '../state/controller';
import type {WindowState} from '../state/model';
import {formatAdapterName} from '../state/selectors';
import {AdapterPicker} from './AdapterPicker';

export function ServiceOverview({state, actions}: {state: WindowState; actions: Controller}) {
  const s = state.serviceError ? null : state.service;
  const adapterName = (id: string) => formatAdapterName(state.adapters.find(a => a.adapterGuid === id));
  const switching = Boolean(state.saved && state.selectedAdapter && state.saved.adapter !== state.selectedAdapter);

  let tone: 'idle' | 'ok' | 'warn' | 'bad' = 'idle';
  let headline = '正在读取状态';
  let summary = '';

  if (state.serviceError) {
    tone = 'warn';
    headline = '服务暂不可读';
    summary = '请刷新或打开日志核查';
  } else if (!s) {
    tone = 'idle';
    headline = '正在读取';
  } else if (!s.installed) {
    tone = 'idle';
    headline = '守护未启用';
    summary = '断网或重启未登录时自动重连';
  } else {
    const unreachable = s.target === 'unreachable';
    const hasWarn = !s.running || s.stale || s.validation === 'review' || s.target === 'recovering';
    tone = unreachable ? 'bad' : hasWarn ? 'warn' : 'ok';
    headline = s.running ? '守护运行中' : '守护已停止';
    const parts = [
      s.automatic ? '开机自启' : '手动启动',
      accountLabel(s),
      targetLabel(s),
      s.stale && s.detail ? '上次记录：' + s.detail : null,
    ].filter(Boolean);
    summary = parts.join(' · ');
  }

  const Icon = tone === 'warn' || tone === 'bad' ? AlertTriangle : s?.running ? Activity : ShieldCheck;

  return (
    <section className="panel overview" aria-label="服务状态">
      <div className="overview-status">
        <span className="service-status-pill" data-state={tone}>
          <Icon size={15} />
          <strong>{headline}</strong>
        </span>
        {summary && <span className="service-summary-text" title={summary}>{summary}</span>}
        {switching && (
          <span className="adapter-warning" title={`已部署网卡：${adapterName(state.saved!.adapter)} · 当前编辑：${adapterName(state.selectedAdapter!)}`}>
            已部署 · {adapterName(state.saved!.adapter)} / 当前编辑 · {adapterName(state.selectedAdapter!)}
          </span>
        )}
      </div>
      <AdapterPicker state={state} actions={actions} />
    </section>
  );
}
