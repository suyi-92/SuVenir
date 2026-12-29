import {Button, Dialog, Notice, Tabs} from '@sukit/primitives';
import {RefreshCw} from 'lucide-react';
import {targetLabel} from '../domain/status';
import type {DiagnosticsRequest, ServiceSnapshot} from '../runtime/contracts';
import type {Controller} from '../state/controller';
import type {WindowDialog} from '../state/model';

const labels = {status: '状态摘要', events: '当前事件', previousEvents: '历史事件', setup: '部署诊断'};
const files = {status: 'status.txt', events: 'events.log', previousEvents: 'events.log.1', setup: 'setup.log'};
type Source = DiagnosticsRequest['source'];

function Summary({service}: {service: ServiceSnapshot | null}) {
  if (!service) return <p>服务状态暂不可读。</p>;
  const account = {unknown: '尚未校验', pending: '等待校验', passed: '校验通过', review: '待复核'};
  return <dl className="diagnostic-summary">
    <dt>服务注册</dt><dd>{service.installed ? '已注册' : '未注册'}</dd>
    <dt>运行状态</dt><dd>{service.running ? '运行中' : '未运行'}
      {service.installed && (service.automatic ? ' · 开机自启' : ' · 手动启动')}</dd>
    <dt>本次启动账户</dt><dd>{account[service.validation]}</dd>
    <dt>最近目标检测</dt><dd>{targetLabel(service, true)}</dd>
    <dt>最近上报</dt><dd>{service.reportedAt ?? '暂无记录'}</dd>
    <dt>状态年龄</dt><dd>{service.ageSeconds == null ? '—' : service.ageSeconds + ' 秒'}</dd>
    <dt>陈旧阈值</dt><dd>超过 {service.staleAfterSeconds} 秒</dd>
  </dl>;
}

function Log({text, transactionId}: {text: string; transactionId?: string}) {
  if (!transactionId) return <pre className="diagnostic-text">{text || '暂无记录'}</pre>;
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith(transactionId + ' '));
  if (start < 0) return <Notice tone="warning">未找到事务 ID · {transactionId} 的部署记录。</Notice>;
  const next = lines.findIndex((line, i) => i > start && /^[a-f0-9]{32} /i.test(line));
  return <pre className="diagnostic-text"><mark>{transactionId}</mark>
    {lines.slice(start, next < 0 ? undefined : next).join('\n').slice(transactionId.length)}</pre>;
}

interface Props {
  dialog: Extract<WindowDialog, {kind: 'diagnostics'}>;
  actions: Controller;
  service: ServiceSnapshot | null;
}

export function DiagnosticsDialog({dialog, actions, service}: Props) {
  const {request, result, error} = dialog;
  const {source, transactionId} = request;
  return (
    <Dialog open placement="side" title="运行状态与日志" description="只读诊断 · 支持选择与复制"
      onOpenChange={open => !open && actions.closeDialog()}>
      <div className="diagnostics">
        <Notice tone="warning">分享前请脱敏配置名、SSID、指纹与端点</Notice>
        <Tabs label="诊断内容" value={source} onValueChange={value => actions.diagnostics({...request, source: value as Source})}
          items={(Object.keys(labels) as Source[]).map(key => ({
            value: key, label: labels[key], content: <>
              <div className="diagnostic-tools">
                <strong>{files[key]}</strong>
                <Button icon={<RefreshCw size={14} />} size="sm" onClick={() => actions.diagnostics(request)}
                  disabled={!result && !error}>刷新诊断</Button>
              </div>
              {key === 'status' && <Summary service={service} />}
              {error ? <Notice tone="danger">{error.message}</Notice> :
                result ? <Log text={result.text} transactionId={key === 'setup' ? transactionId : undefined} /> :
                  <p role="status">读取中…</p>}
              {result?.truncated && <Notice tone="info">内容过长，仅显示部分记录。</Notice>}
            </>,
          }))} />
      </div>
    </Dialog>
  );
}
