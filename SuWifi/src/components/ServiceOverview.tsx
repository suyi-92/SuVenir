import {Activity, Clock3, Globe, ShieldCheck, ShieldUser, type LucideIcon} from 'lucide-react';
import {accountLabel, targetLabel} from '../domain/status';
import type {WindowState} from '../state/model';
import {formatAdapterName} from '../state/selectors';

function Fact({icon: Icon, label, value, tone}: {
  icon: LucideIcon; label: string; value: string; tone?: 'ok' | 'warn' | 'bad';
}) {
  return (
    <div className="service-fact" data-state={tone}>
      <span className="fact-icon"><Icon size={20} /></span>
      <div><dt>{label}</dt><dd>{value}</dd></div>
    </div>
  );
}

export function ServiceOverview({state}: {state: WindowState}) {
  const s = state.serviceError ? null : state.service;
  const adapterName = (id: string) => formatAdapterName(state.adapters.find(a => a.adapterGuid === id));
  const switching = state.saved && state.selectedAdapter && state.saved.adapter !== state.selectedAdapter;
  const pending = state.serviceError ? '暂不可读' : '读取中';
  const warning = state.serviceError ? 'warn' : undefined;
  return (
    <section className="panel overview" aria-label="服务状态">
      <dl className="service-facts">
        <Fact icon={ShieldCheck} label="开机守护" value={!s ? pending : s.installed ? '已注册' : '未启用'}
          tone={s?.installed ? 'ok' : warning} />
        <Fact icon={Activity} label="后台运行" value={!s ? pending : !s.installed ? '待启用' :
          (s.running ? '运行中' : '已停止') + (s.automatic ? ' · 开机自启' : ' · 手动启动')}
          tone={s?.running ? 'ok' : s?.installed ? 'warn' : warning} />
        <Fact icon={ShieldUser} label="后台权限" value={!s ? pending : !s.installed ? '启用时校验' : accountLabel(s)}
          tone={s?.stale || s?.validation === 'review' ? 'warn' : s?.validation === 'passed' ? 'ok' : warning} />
        <Fact icon={Globe} label="网络巡检" value={!s ? pending : !s.installed ? '待启用' : targetLabel(s)}
          tone={s?.stale || s?.target === 'recovering' ? 'warn' : s?.target === 'reachable' ? 'ok' :
            s?.target === 'unreachable' ? 'bad' : warning} />
      </dl>
      <div className="service-detail">
        <Clock3 size={14} />
        {s?.reportedAt && <time>最近上报 {s.reportedAt}</time>}
        <span>{state.serviceError ? '服务状态暂不可读' : !s ? '正在读取服务状态' :
          s.stale ? '状态长时间未更新，以下仅为上次上报记录：' + s.detail :
          s.running ? [s.stateText, s.detail].filter(Boolean).join(' · ') || '等待首次状态上报' : s.installed ? '服务已注册，当前未运行。' :
          '勾选常用 Wi-Fi 并启用后，断网或重启未登录时将按顺序自动重连。'}</span>
      </div>
      {switching && <div className="adapter-warning">已部署网卡 · {adapterName(state.saved!.adapter)}
        <span>当前编辑 · {adapterName(state.selectedAdapter!)}</span></div>}
    </section>
  );
}
