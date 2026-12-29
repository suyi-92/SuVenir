import {Button, ConfirmDialog, Dialog} from '@sukit/primitives';
import type {Controller} from '../state/controller';
import type {WindowDialog} from '../state/model';

const prompts = {
  switchAdapter: ['切换守护网卡', '将守护目标切换至当前网卡，使用这张网卡的白名单。'],
  repair: ['重建配置文件', '将使用当前选择覆盖损坏的配置文件。'],
  identityChanged: ['确认身份变更', '以下同名配置的网络身份已变更，请核对名称与认证方式。'],
  openRisk: ['开放网络风险确认', '以下网络没有无线加密，通信可能被旁听。允许服务在登录前自动连接吗？'],
  removeMissing: ['移除缺失配置', '保存后将从白名单移除以下缺失或未确认的配置。'],
  reload: ['重新加载配置', '将放弃所有网卡的未保存草稿，并载入磁盘配置。'],
  remove: ['停用并卸载服务', '停止自动轮询并移除开机服务。保留配置和日志，当前连接不变。'],
};

interface Props {
  dialog: Exclude<WindowDialog, {kind: 'advanced' | 'diagnostics'}>;
  actions: Controller;
  busy: boolean;
}

export function DeploymentFlow({dialog, actions, busy}: Props) {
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
  const [title, description] = prompts[step.kind];
  return (
    <ConfirmDialog key={step.kind} open title={title} description={description} onOpenChange={onOpenChange}
      tone="danger" loading={busy} onConfirm={() => actions.confirm(dialog)} confirmLabel="确认">
      {'names' in step && <div className="confirmation-names">{step.names.join('\n')}</div>}
    </ConfirmDialog>
  );
}
