import {Button} from '@sukit/primitives';
import {Activity, Radar} from 'lucide-react';
import type {WindowState} from '../state/model';
import {ready} from '../state/selectors';

interface Props {state: WindowState; onProbe: () => void}

export function ProbeButton({state, onProbe}: Props) {
  return <Button className="probe-button" size="sm" icon={<Radar size={15} />} disabled={!ready(state) || !!state.connecting}
    aria-busy={state.probing} aria-disabled={state.probing || !ready(state) || !!state.connecting}
    onClick={() => {if (!state.probing) onProbe();}}>{state.probing ? '检测中' : '检测网络'}</Button>;
}

function outcome({health}: NonNullable<WindowState['probe']>) {
  return (health.scope === 'Internet' ? '公网' : '局域网') + '目标' + (health.online ? '可达' : '不可达');
}

export function ProbeSummary({state}: Pick<Props, 'state'>) {
  const result = state.probe;
  const summary = state.probing ? '正在验证目标…' : state.probeError ||
    (result && outcome(result) + ' · ' + result.elapsedMs + ' ms');
  if (!summary) return null;
  return <div className="probe-summary">
    <span role="status" title={summary}>{summary}</span>
    <Button variant="ghost" size="sm" onClick={() => {
      const panel = document.getElementById('manual-probe');
      panel?.focus({preventScroll: true});
      panel?.scrollIntoView({block: 'nearest'});
    }}>
      详情
    </Button>
  </div>;
}

export function ManualProbe({state, onProbe}: Props) {
  const result = state.probe;
  const health = result?.health;
  const endpoint = [health?.protocol?.toUpperCase(), health?.family, health?.endpoint].filter(Boolean).join(' · ');
  return (
    <section className="panel observation" id="manual-probe" tabIndex={-1} aria-label="手动检测">
      <div className="card-heading">
        <h2><Activity size={18} />手动检测</h2>
        <ProbeButton state={state} onProbe={onProbe} />
      </div>
      <div className="probe-result" aria-live="polite">
        {state.probing && result ? <>
          <strong>正在重新验证目标…</strong>
          <span>上次检测（{result.time}）：{outcome(result)}</span>
        </> : state.probeError ? <span className="problem">{state.probeError}</span> :
          result && health ? <>
            <strong className={health.online ? 'healthy' : 'problem'}>{outcome(result)}</strong>
            {endpoint && <span>{endpoint}</span>}
            <span>{[result.time, result.elapsedMs + ' ms', health.detail].filter(Boolean).join(' · ')}</span>
          </> : <>
            <strong>{state.probing ? '正在验证目标…' : '尚未检测'}</strong>
            <span>使用当前网卡与检测策略测试连通性，不切换网络。</span>
          </>}
      </div>
    </section>
  );
}
