import {Button, Dialog, EmptyState, Notice, Tabs, useScrollArea, type MenuItemEntry} from '@sukit/primitives';
import {useLayoutEffect, useRef, useState, type RefObject} from 'react';
import {Check, FileText, RefreshCw} from 'lucide-react';
import {accountLabel, orderLogNewestFirst, targetLabel, type DiagnosticLogSource} from '../domain/status';
import type {DiagnosticsRequest, ServiceSnapshot} from '../runtime/contracts';
import {copyToClipboard} from '../runtime/contextMenuGuard';
import type {Controller} from '../state/controller';
import type {WindowDialog} from '../state/model';
import {DesktopContextMenu} from './DesktopContextMenu';

const labels = {status: '状态摘要', events: '当前事件', previousEvents: '历史事件', setup: '部署诊断'};
const files = {events: 'events.log', previousEvents: 'events.log.1', setup: 'setup.log'};
const empty = {
  events: '启用守护服务后，运行和网络恢复事件会显示在这里。',
  previousEvents: '当前日志轮换后，可在这里查阅上一份事件记录。',
  setup: '部署或卸载出现告警与错误时，可在这里查阅诊断详情。',
};
type Source = DiagnosticsRequest['source'];

function Summary({service, onRefresh, refreshing}: {service: ServiceSnapshot | null; onRefresh: () => void; refreshing?: boolean}) {
  const summaryRef = useRef<HTMLDListElement>(null);
  const summaryScroll = useScrollArea(summaryRef);
  if (!service) return <p>服务状态暂不可读。</p>;
  const items: MenuItemEntry[] = [
    {
      id: 'copy-summary',
      action: 'copy',
      label: '复制选中或全部状态摘要',
      onSelect: () => {
        const sel = window.getSelection()?.toString().trim();
        copyToClipboard(sel || summaryRef.current?.innerText || '');
      },
    },
    {
      id: 'refresh-summary',
      action: 'refresh',
      label: '刷新诊断',
      disabled: Boolean(refreshing),
      onSelect: onRefresh,
    },
  ];
  return (
    <DesktopContextMenu label="状态摘要快捷操作" items={items}>
      <dl ref={summaryScroll} className="diagnostic-summary">
        <dt>服务注册</dt><dd>{service.installed ? '已注册' : '未注册'}</dd>
        <dt>运行状态</dt><dd>{service.running ? '运行中' : '未运行'}
          {service.installed && (service.automatic ? ' · 开机自启' : ' · 手动启动')}</dd>
        <dt>本次启动账户</dt><dd>{accountLabel(service)}</dd>
        {service.stateText && <>
          <dt>{service.running ? '当前状态' : '上次上报状态'}</dt>
          <dd>{service.stateText}{(!service.running || service.stale) && '（历史）'}</dd>
        </>}
        <dt>最近目标检测</dt><dd>{targetLabel(service, true)}</dd>
        <dt>最近上报</dt><dd>{service.reportedAt ?? '尚未上报'}</dd>
        <dt>状态年龄</dt><dd>{service.ageSeconds == null ? '—' : service.ageSeconds + ' 秒'}</dd>
        <dt>陈旧阈值</dt><dd>超过 {service.staleAfterSeconds} 秒</dd>
        {service.detail && <><dt>上报详情</dt><dd>{service.detail}</dd></>}
      </dl>
    </DesktopContextMenu>
  );
}

function Log({
  text,
  source,
  transactionId,
  logRef,
  onRefresh,
  refreshing,
}: {
  text: string;
  source: DiagnosticLogSource;
  transactionId?: string;
  logRef: RefObject<HTMLPreElement | null>;
  onRefresh: () => void;
  refreshing?: boolean;
}) {
  const scrollRef = useScrollArea(logRef);
  const displayText = transactionId ? text : orderLogNewestFirst(text, source);
  const viewKey = source + ':' + (transactionId ?? '');
  const anchorRef = useRef<{key: string; text: string; scrollHeight: number}>({key: '', text: '', scrollHeight: 0});
  useLayoutEffect(() => {
    const el = logRef.current;
    if (!el) return;
    const prev = anchorRef.current;
    if (
      !transactionId &&
      prev.key === viewKey &&
      prev.text &&
      displayText !== prev.text &&
      displayText.endsWith('\n' + prev.text) &&
      el.scrollTop > 0 &&
      prev.scrollHeight > 0
    ) {
      const delta = el.scrollHeight - prev.scrollHeight;
      if (delta > 0) el.scrollTop += delta;
    }
    anchorRef.current = {key: viewKey, text: displayText, scrollHeight: el.scrollHeight};
  });
  const items: MenuItemEntry[] = [
    {
      id: 'copy-log',
      action: 'copy',
      label: '复制选中或全部日志内容',
      onSelect: () => {
        const sel = window.getSelection()?.toString().trim();
        copyToClipboard(sel || logRef.current?.innerText || displayText);
      },
    },
    {
      id: 'refresh-log',
      action: 'refresh',
      label: '刷新诊断',
      disabled: Boolean(refreshing),
      onSelect: onRefresh,
    },
  ];
  if (!transactionId) {
    return (
      <DesktopContextMenu label="诊断日志快捷操作" items={items}>
        <pre ref={scrollRef} className="diagnostic-text" tabIndex={0}
          onScroll={e => { anchorRef.current.scrollHeight = e.currentTarget.scrollHeight; }}>{displayText}</pre>
      </DesktopContextMenu>
    );
  }
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex(line => line.startsWith(transactionId + ' '));
  if (start < 0) return <Notice tone="warning">未找到事务 ID · {transactionId} 的部署记录。</Notice>;
  const next = lines.findIndex((line, i) => i > start && /^[a-f0-9]{32} /i.test(line));
  return (
    <DesktopContextMenu label="事务日志快捷操作" items={items}>
      <pre ref={scrollRef} className="diagnostic-text" tabIndex={0}><mark>{transactionId}</mark>
        {lines.slice(start, next < 0 ? undefined : next).join('\n').slice(transactionId.length)}</pre>
    </DesktopContextMenu>
  );
}

interface Props {
  dialog: Extract<WindowDialog, {kind: 'diagnostics'}>;
  actions: Controller;
  service: ServiceSnapshot | null;
}

export function DiagnosticsDialog({dialog, actions, service}: Props) {
  const {request, result, error} = dialog;
  const {source, transactionId} = request;
  const [initialTransaction] = useState(transactionId);
  const [wide, setWide] = useState(false);
  const [wrap, setWrap] = useState(true);
  const log = useRef<HTMLPreElement>(null);
  const hasText = !!result?.text.trim();
  const refresh = <Button icon={<RefreshCw size={14} />} size="sm" onClick={() => actions.diagnostics(request, true)}
    loading={dialog.refreshing}>刷新诊断</Button>;
  return (
    <Dialog open placement="side" className={wide && source !== 'status' ? 'log-drawer wide' : 'log-drawer'}
      title="运行状态与日志" description="只读诊断 · 支持选择与复制"
      onOpenChange={open => !open && actions.closeDialog()}>
      <div className="diagnostics" data-wrap={wrap}>
        <Tabs className="diagnostic-tabs" label="诊断内容" value={source}
          onValueChange={value => actions.diagnostics(value === source ? request : {source: value as Source})}
          items={(Object.keys(labels) as Source[]).map(key => ({
            value: key, label: labels[key], content: key === 'status' ? <>
              <div className="diagnostic-tools">
                <span className="diagnostic-meta">{service?.reportedAt ? '最近上报 · ' + service.reportedAt : '服务运行概况'}</span>
                {refresh}
              </div>
              <Summary service={service} onRefresh={() => actions.diagnostics(request, true)} refreshing={dialog.refreshing} />
            </> : <>
              <div className="diagnostic-tools">
                <strong>{files[key]}</strong>
                {key === 'setup' && initialTransaction && <Button size="sm" variant="ghost" onClick={() => actions.diagnostics(
                  transactionId ? {source: 'setup'} : {source: 'setup', transactionId: initialTransaction}
                )}>{transactionId ? '查看全部部署日志' : '仅看本次事务'}</Button>}
                <div className="diagnostic-view">
                  {hasText && <>
                    <Button size="sm" onClick={() => setWide(!wide)}>{wide ? '收窄' : '宽屏'}</Button>
                    <Button size="sm" aria-pressed={wrap} variant="secondary" className="wrap-toggle" data-active={wrap}
                      icon={<Check size={13} style={{visibility: wrap ? 'visible' : 'hidden'}} />}
                      onClick={() => setWrap(!wrap)}>自动换行</Button>
                    <Button size="sm" onClick={() => {
                      if (log.current) log.current.scrollTop = 0;
                    }}>跳至最新</Button>
                  </>}
                  {refresh}
                </div>
              </div>
              {error && <Notice tone="danger">{error.message}</Notice>}
              {!result ? !error && <p role="status">读取中…</p> :
                hasText || transactionId ? <Log logRef={log} source={key} text={result.text} transactionId={transactionId}
                  onRefresh={() => actions.diagnostics(request, true)} refreshing={dialog.refreshing} /> :
                <EmptyState className="diagnostic-empty" role="status" icon={<FileText size={24} />}
                  title={labels[key] + ' · 暂无记录'} description={empty[key]} />}
              {result?.truncated && <Notice tone="info">内容过长，仅显示部分记录。</Notice>}
            </>,
          }))} />
        <p className="diagnostic-privacy">分享前请脱敏配置名、SSID、指纹与端点</p>
      </div>
    </Dialog>
  );
}
