import {Activity, Clock3, Globe, ShieldCheck, ShieldUser, type LucideIcon} from 'lucide-react';
import {targetLabel} from '../domain/status';
import type {WindowState} from '../state/model';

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
  const adapterName = (id: string) => state.adapters.find(a => a.adapterGuid === id)?.name ?? '已保存网卡';
  const switching = state.saved && state.selectedAdapter && state.saved.adapter !== state.selectedAdapter;
  const validation = {unknown: '尚未校验', pending: '等待校验', passed: '校验通过', review: '待复核'};
  const pending = state.serviceError ? '暂不可读' : '读取中';
  const warning = state.serviceError ? 'warn' : undefined;
  return (
    <section className="panel overview" aria-label="服务状态">
      <dl className="service-facts">
        <Fact icon={ShieldCheck} label="服务注册" value={!s ? pending : s.installed ? '已注册' : '尚未启用'}
          tone={s?.installed ? 'ok' : warning} />
        <Fact icon={Activity} label="运行状态" value={!s ? pending : !s.installed ? '未运行' :
          (s.running ? '运行中' : '未运行') + (s.automatic ? ' · 开机自启' : ' · 手动启动')}
          tone={s?.running ? 'ok' : s?.installed ? 'warn' : warning} />
        <Fact icon={ShieldUser} label="服务账户" value={s ? validation[s.validation] : pending}
          tone={s?.validation === 'passed' ? 'ok' : s?.validation === 'review' ? 'warn' : warning} />
        <Fact icon={Globe} label="目标探测" value={s ? targetLabel(s) : pending}
          tone={s?.stale || s?.target === 'recovering' ? 'warn' : s?.target === 'reachable' ? 'ok' :
            s?.target === 'unreachable' ? 'bad' : warning} />
      </dl>
      <div className="service-detail">
        <Clock3 size={14} />
        {s?.reportedAt && <time>最近上报 {s.reportedAt}</time>}
        <span>{state.serviceError ? '服务状态暂不可读' : !s ? '正在读取服务状态' :
          s.stale ? '状态长时间未更新，最近一次上报仅供参考。' + s.detail :
          s.running ? [s.stateText, s.detail].filter(Boolean).join(' · ') || '等待首次状态上报' : s.installed ? '服务已注册，当前未运行。' :
          '启用后，服务将在网络故障时按白名单自动恢复连接。'}</span>
      </div>
      {switching && <div className="adapter-warning">已部署网卡 · {adapterName(state.saved!.adapter)}
        <span>当前编辑 · {adapterName(state.selectedAdapter!)}</span></div>}
    </section>
  );
}
