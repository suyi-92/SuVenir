import {Button} from '@sukit/primitives';
import {Activity, Radar} from 'lucide-react';
import type {WindowState} from '../state/model';
import {ready} from '../state/selectors';

export function ManualProbe({state, onProbe}: {state: WindowState; onProbe: () => void}) {
  const result = state.probe;
  const health = result?.health;
  return (
    <section className="panel observation" aria-label="手动检测">
      <div className="card-heading">
        <h2><Activity size={18} />手动检测</h2>
        <Button size="sm" icon={<Radar size={15} />} disabled={!ready(state)} loading={state.probing}
          onClick={onProbe}>{state.probing ? '检测中' : '检测网络'}</Button>
      </div>
      <div className="probe-result" aria-live="polite">
        {state.probeError ? <span className="problem">{state.probeError}</span> :
          result && health ? <>
            <strong className={health.online ? 'healthy' : 'problem'}>
              {health.scope === 'Internet' ? '公网' : '局域网'}目标{health.online ? '可达' : '不可达'}
            </strong>
            <span>{[health.protocol?.toUpperCase(), health.family, health.endpoint].filter(Boolean).join(' · ')}</span>
            <span>{result.time} · {result.elapsedMs} ms · {health.detail}</span>
          </> : <>
            <strong>{state.probing ? '正在验证目标…' : '尚未检测'}</strong>
            <span>使用当前网卡与草稿策略，不切换网络。</span>
          </>}
      </div>
    </section>
  );
}
