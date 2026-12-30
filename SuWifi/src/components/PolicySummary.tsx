import {Button} from '@sukit/primitives';
import {Pencil, SlidersHorizontal} from 'lucide-react';
import type {Settings} from '../runtime/contracts';
import {hasInternet, presetTargets} from '../domain/probePolicy';

export function PolicySummary({settings, onEdit, disabled}: {settings?: Settings; onEdit: () => void; disabled: boolean}) {
  const count = settings && (settings.preset === 'Custom' ? settings.targets.length : presetTargets(settings.preset).length);
  const family = {Any: '任一地址族', IPv4Only: '仅 IPv4', IPv6Only: '仅 IPv6'};
  return (
    <section className="panel observation policy-summary">
      <div className="card-heading">
        <h2><SlidersHorizontal size={17} />断网检测策略</h2>
        <Button size="sm" variant="ghost" icon={<Pencil size={14} />} onClick={onEdit} disabled={disabled}>编辑</Button>
      </div>
      {settings ? <>
        <p>{settings.preset === 'Custom' ? '自定义' : settings.preset} · {count} 个端点 · {hasInternet(settings) ? '公网目标' : '仅局域网'} · {family[settings.family]}</p>
        <dl className="parameters">
          <div><dt>检测间隔</dt><dd>{settings.interval} 秒</dd></div>
          <div><dt>连续失败</dt><dd>{settings.failures} 次</dd></div>
          <div><dt>连接等待</dt><dd>{settings.joinSeconds} 秒</dd></div>
          <div><dt>轮间等待</dt><dd>{settings.roundDelay} 秒</dd></div>
        </dl>
      </> : <p>选择无线网卡后查看策略</p>}
    </section>
  );
}
