import {useLayoutEffect, useRef} from 'react';
import {Button, ConfirmDialog, Dialog} from '@sukit/primitives';
import type {Controller} from '../state/controller';
import type {WindowDialog, WindowState} from '../state/model';
import {formatAdapterName} from '../state/selectors';

const prompts = {
  switchAdapter: ['切换守护网卡', '将守护目标切换至当前网卡，使用这张网卡的白名单。', '切换守护网卡'],
  repair: ['重建配置文件', '将使用当前选择覆盖损坏的配置文件。', '重建配置'],
  identityChanged: ['确认身份变更', '以下同名配置的网络身份已变更，请核对名称与认证方式。', '确认身份更新'],
  openRisk: ['开放网络风险确认', '以下网络没有无线加密，通信可能被旁听。允许服务在登录前自动连接吗？', '允许开放网络'],
  removeMissing: ['移除缺失配置', '保存后将从白名单移除以下缺失或未确认的配置。', '确认移除'],
  reload: ['重新加载配置', '将放弃所有网卡的未保存草稿，并载入磁盘配置。', '放弃草稿并重载'],
  remove: ['停用并卸载服务', '停止自动轮询并移除开机服务。保留配置和日志，当前连接不变。', '停用并卸载'],
};

interface Props {
  dialog: Exclude<WindowDialog, {kind: 'advanced' | 'diagnostics' | 'connect' | 'addWifi' | 'forgetWifi'}>;
  actions: Controller;
  state: WindowState;
}

export function DeploymentFlow({dialog, actions, state}: Props) {
  const {busy} = state;
  const heading = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    if (dialog.kind === 'apply' && dialog.steps.length < dialog.total) {
      heading.current?.closest('[role="alertdialog"]')?.querySelector<HTMLButtonElement>('button[data-variant="secondary"]')
        ?.focus({preventScroll: true});
    }
  }, [dialog]);
  const onOpenChange = (open: boolean) => {if (!open && !busy) actions.closeDialog();};
  if (dialog.kind === 'failure') {
    const {message, transactionId} = dialog.error;
    return (
      <Dialog open title="未能完成设置" description="请核对错误详情后重试。" onOpenChange={onOpenChange}
        footer={<>
          {transactionId && <Button onClick={() => actions.diagnostics({source: 'setup', transactionId})}>
            查看本次部署诊断
          </Button>}
          <Button data-autofocus="true" onClick={actions.closeDialog}>关闭</Button>
        </>}>
        {transactionId && <div className="transaction">事务 ID · {transactionId}</div>}
        <pre className="diagnostic-text">{message}</pre>
      </Dialog>
    );
  }
  const step = dialog.kind === 'apply' ? dialog.steps[0] : dialog;
  const [title, description, label] = prompts[step.kind];
  const progress = dialog.kind === 'apply' && dialog.total > 1
    ? '第 ' + (dialog.total - dialog.steps.length + 1) + ' / ' + dialog.total + ' 步 · ' : '';
  const danger = ['remove', 'repair', 'openRisk', 'reload'].includes(step.kind);
  const adapterName = (id?: string) => formatAdapterName(state.adapters.find(a => a.adapterGuid === id));
  const confirmDisabled = busy || state.refreshing || state.deploying || state.inheritedDeploying || state.reconciling || state.closingWindow;
  return (
    <ConfirmDialog open title={<span ref={heading}>{title}</span>} description={progress + description} onOpenChange={onOpenChange}
      tone={danger ? 'danger' : 'primary'} loading={busy} confirmDisabled={confirmDisabled}
      onConfirm={() => actions.confirm(dialog)} confirmLabel={label}>
      {step.kind === 'switchAdapter' && dialog.kind === 'apply' && <div className="confirmation-names">
        <div>原守护网卡：{adapterName(state.saved?.adapter)}</div>
        <div>切换至目标网卡：{adapterName(dialog.request.settings.adapter)}</div>
      </div>}
      {step.kind === 'identityChanged' && <div className="confirmation-names">
        {step.changes.map(({name, auth, authTag, previousAuth, ssidHex, previousSsidHex}) => <div key={name}>
          {name} · 当前 {auth} ({authTag})，原记录 {previousAuth || '未记录'}
          {previousSsidHex && <div>SSID（十六进制）· 当前 {ssidHex}，原记录 {previousSsidHex}</div>}
        </div>)}
      </div>}
      {'names' in step && <div className="confirmation-names">{step.names.join('\n')}</div>}
    </ConfirmDialog>
  );
}
