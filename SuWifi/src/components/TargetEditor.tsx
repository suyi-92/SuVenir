import {Button, SegmentedControl, Select, TextField} from '@sukit/primitives';
import {Plus, Trash2} from 'lucide-react';
import type {ProbeProtocol, ProbeScope, ProbeTarget} from '../runtime/contracts';
import {changeProtocol, effectiveScope} from '../domain/probePolicy';
import {NumberField, unsigned} from './NumberField';

export interface Endpoint extends Omit<ProbeTarget, 'port' | 'expectedStatus'> {
  endpointId: string;
  port: string;
  expectedStatus: string;
}

export function endpoint(id: number, target: ProbeTarget = {protocol: 'Tls', host: '', port: 443, expectedStatus: 0}): Endpoint {
  return {...target, endpointId: String(id), port: String(target.port), expectedStatus: String(target.expectedStatus)};
}

export function probeTarget(item: Endpoint): ProbeTarget {
  const {protocol, host, port, expectedStatus, sniHost, path, explicitScope} = item;
  return changeProtocol({
    protocol, host, port: unsigned(port), expectedStatus: unsigned(expectedStatus),
    ...(explicitScope && {explicitScope}), ...(sniHost && {sniHost}), ...(path !== undefined && {path}),
  }, protocol);
}

interface Props {
  items: Endpoint[];
  active: Endpoint;
  onSelect: (id: string) => void;
  onChange: (item: Endpoint) => void;
  onAdd: () => void;
  onRemove: () => void;
}

export function TargetEditor({items, active, onSelect, onChange, onAdd, onRemove}: Props) {
  const {protocol, host, explicitScope, path} = active;
  const tcp = protocol === 'Tcp';
  const https = protocol === 'Https';
  const scope = effectiveScope(probeTarget(active));
  const update = (fields: Partial<Endpoint>) => onChange({...active, ...fields});
  function setProtocol(next: ProbeProtocol) {
    const normalized = changeProtocol(probeTarget(active), next);
    update({protocol: next, path: normalized.path, sniHost: normalized.sniHost,
      explicitScope: normalized.explicitScope, expectedStatus: next === 'Https' ? active.expectedStatus : '0'});
  }
  return (
    <section className="target-editor" aria-label="自定义端点">
      <div className="endpoint-bar">
        <strong>端点 {items.length} / 8</strong>
        <Select aria-label="选择端点" value={active.endpointId} onValueChange={onSelect}
          options={items.map((item, index) => ({
            value: item.endpointId, label: '端点 ' + (index + 1) + ' · ' + item.protocol.toUpperCase() + ' · ' + (item.host || '待填写'),
          }))} />
        <Button icon={<Plus size={15} />} disabled={items.length >= 8} onClick={onAdd}>新增</Button>
        <Button icon={<Trash2 size={15} />} disabled={items.length <= 1} onClick={onRemove}>删除</Button>
      </div>
      <div className="target-fields" key={active.endpointId} data-endpoint-id={active.endpointId}>
        <div className="option-field">
          <span>协议</span>
          <SegmentedControl<ProbeProtocol> label="协议" value={protocol} fullWidth onValueChange={setProtocol}
            options={[{value: 'Tls', label: 'TLS'}, {value: 'Https', label: 'HTTPS'}, {value: 'Tcp', label: 'TCP'}]} />
        </div>
        <TextField label="主机 / IP" value={host} maxLength={256} placeholder="example.com" spellCheck={false}
          onChange={e => update({host: e.currentTarget.value})} />
        <NumberField label="端口" value={active.port} min={1} max={65535} onChange={port => update({port})} />
        <div className="option-field">
          <span>作用域 · {tcp ? 'TCP 固定' : explicitScope ? '已指定' : '自动推导'}</span>
          <SegmentedControl<ProbeScope> label="作用域" fullWidth value={scope}
            options={[{value: 'Internet', label: '公网', disabled: tcp}, {value: 'Lan', label: '局域网', disabled: tcp}]}
            onValueChange={explicitScope => update({explicitScope})} />
        </div>
        <TextField label="证书校验域名 (SNI)" value={active.sniHost ?? ''} disabled={tcp}
          maxLength={256} placeholder={tcp ? '' : '直连 IP 时必填'} spellCheck={false}
          onChange={e => update({sniHost: e.currentTarget.value})} />
        <div className="path-field"><TextField label="HTTPS 路径" value={path ?? ''} disabled={!https}
          maxLength={256} placeholder={https ? '/generate_204' : ''} spellCheck={false}
          onChange={e => update({path: e.currentTarget.value})} /></div>
        <NumberField label="预期状态码" value={active.expectedStatus} min={0} max={399} disabled={!https}
          onChange={expectedStatus => update({expectedStatus})} />
      </div>
      <p className="target-help">{https
        ? '状态码 0 接受 200–299，/generate_204 及其查询串仅接受 204。指定 200–399 时精确匹配。'
        : tcp ? 'TCP 仅用于局域网，目标须为私有地址，域名解析结果也受此限制。'
          : 'TLS 校验证书与域名。私有 IP 自动归入局域网，手动选择作用域后将保持该选择。'}</p>
    </section>
  );
}
