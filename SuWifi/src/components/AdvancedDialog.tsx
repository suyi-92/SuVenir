import {useRef, useState} from 'react';
import {Button, Dialog, Notice, Select} from '@sukit/primitives';
import {RotateCcw} from 'lucide-react';
import type {AddressFamilyPolicy, AppError, ProbePreset, Settings} from '../runtime/contracts';
import type {Controller} from '../state/controller';
import {defaultSettings, timingBounds} from '../domain/settings';
import {hasInternet, presetTargets, validateProbe} from '../domain/probePolicy';
import {NumberField, unsigned} from './NumberField';
import {endpoint, probeTarget, TargetEditor} from './TargetEditor';

const parameters = {interval: '检测间隔（秒）', failures: '连续失败（次）', joinSeconds: '连接等待（秒）', roundDelay: '轮间等待（秒）'};
const keys = Object.keys(parameters) as (keyof typeof parameters)[];
const fields: Record<string, string> = {
  host: '主机 / IP', port: '端口', path: 'HTTPS 路径', sniHost: 'SNI', expectedStatus: '预期状态码', family: '必需地址族',
};

function formValues(settings: Settings) {
  const {interval, failures, joinSeconds, roundDelay, family, preset, targets} = settings;
  const items = targets.map((t, i) => endpoint(i + 1, t));
  if (preset === 'Custom' && !items.length) items.push(endpoint(1));
  return {
    interval: String(interval), failures: String(failures), joinSeconds: String(joinSeconds),
    roundDelay: String(roundDelay), family, preset, items, selected: items[0]?.endpointId,
    originalTargets: structuredClone(targets),
  };
}

function validation(settings: Settings, original: Settings) {
  for (const key of keys) {
    const [min, max] = timingBounds[key];
    if (!(settings[key] >= min && settings[key] <= max)) return parameters[key] + '应为 ' + min + ' 至 ' + max + ' 的整数。';
  }
  const error = validateProbe(settings, original.targets);
  if (!error) return '';
  const index = error.targetIndex;
  const prefix = index !== undefined ? '端点 ' + (index + 1) + ' · ' : '';
  const field = fields[error.field ?? ''];
  return prefix + (field ? field + ' · ' : '') + error.message;
}

function scopeSummary(settings: Settings) {
  if (settings.preset !== 'Custom') return '任一站点通过 TLS 验证即视为公网目标可达。';
  return hasInternet(settings) ? '任一公网目标通过即可。局域网目标仅用于故障恢复时的保底连接。'
    : '全部端点均为局域网目标，任一通过即可。';
}

export function AdvancedDialog({settings, actions}: {settings: Settings; actions: Controller}) {
  const [form, setForm] = useState(() => formValues(settings));
  const [rejected, setRejected] = useState<AppError | null>(null);
  const nextId = useRef(form.items.length + 1);
  const {items, selected, preset, family} = form;
  const active = items.find(item => item.endpointId === selected)!;
  const draft: Settings = {
    ...settings, preset, family, interval: unsigned(form.interval), failures: unsigned(form.failures),
    joinSeconds: unsigned(form.joinSeconds), roundDelay: unsigned(form.roundDelay),
    targets: preset === 'Custom' ? items.map(probeTarget) : form.originalTargets,
  };
  const error = validation(draft, settings) || rejected?.message;

  function edit(patch: Partial<typeof form>) {
    setForm({...form, ...patch});
    setRejected(null);
  }
  function add() {
    const item = endpoint(nextId.current++);
    edit({preset: 'Custom', items: [...items, item], selected: item.endpointId});
  }
  function remove() {
    const remaining = items.filter(item => item !== active);
    edit({items: remaining, selected: remaining[Math.min(items.indexOf(active), remaining.length - 1)].endpointId});
  }

  return (
    <Dialog open size="xl" title="高级参数" description="仅修改当前网卡草稿，保存守护配置后生效。"
      onOpenChange={open => !open && actions.closeDialog()}
      footer={<div className="advanced-footer">
        <Notice tone={error ? 'warning' : 'info'}>{error || scopeSummary(draft)}</Notice>
        <div className="dialog-actions">
          <Button variant="ghost" icon={<RotateCcw size={15} />}
            onClick={() => edit(formValues(defaultSettings(settings.adapter)))}>恢复默认</Button>
          <Button onClick={actions.closeDialog}>取消</Button>
          <Button variant="primary" disabled={!!error} onClick={() => setRejected(actions.commitAdvanced(draft))}>确定</Button>
        </div>
      </div>}>
      <div className="advanced-body">
        <section>
          <h3>检测与恢复周期</h3>
          <div className="advanced-fields">
            {keys.map(key => <NumberField key={key} label={parameters[key]} value={form[key]} autoFocus={key === 'interval'}
              min={timingBounds[key][0]} max={timingBounds[key][1]} onChange={value => edit({[key]: value})} />)}
          </div>
        </section>
        <section>
          <h3>连通性探测与双栈策略</h3>
          <div className="policy-fields">
            <div className="option-field">
              <span>探测模式</span>
              <Select aria-label="探测模式" value={preset}
                options={[{value: 'China', label: 'China · 国内多网'}, {value: 'Global', label: 'Global · 全球通用'},
                  {value: 'Custom', label: 'Custom · 自定义'}]}
                onValueChange={value => {
                  if (value === preset) return;
                  if (value === 'Custom' && !items.length) add();
                  else edit({preset: value as ProbePreset, originalTargets: []});
                }} />
            </div>
            <div className="option-field">
              <span>必需地址族</span>
              <Select aria-label="必需地址族" value={family} onValueChange={value => edit({family: value as AddressFamilyPolicy})}
                options={[{value: 'Any', label: 'Any · IPv4 或 IPv6 任一通过'}, {value: 'IPv4Only', label: 'IPv4Only · 仅 IPv4'},
                  {value: 'IPv6Only', label: 'IPv6Only · 仅 IPv6'}]} />
            </div>
          </div>
        </section>
        {preset === 'Custom' ? <TargetEditor items={items} active={active} onSelect={selected => edit({selected})}
          onChange={updated => edit({items: items.map(item => item === active ? updated : item)})}
          onAdd={add} onRemove={remove} /> :
          <div className="preset-summary">
            <strong>{preset === 'China' ? '国内多网 · 3 个站点' : '全球通用 · 4 个站点'} · TLS 443</strong>
            <span>{presetTargets(preset).map(t => t.host + (t.sniHost ? ' (SNI ' + t.sniHost + ')' : '')).join('、')}</span>
          </div>}
      </div>
    </Dialog>
  );
}
