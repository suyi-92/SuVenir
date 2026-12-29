import {Button, Notice} from '@sukit/primitives';
import type {SuWifiRuntime} from './runtime/contracts';
import {WorkbenchShell} from '@sukit/workbench';
import {Power, Save, ShieldCheck} from 'lucide-react';
import {useSuWifiController} from './state/useSuWifiController';
import {canClearMissing, canDeploy, canRemove, currentDraft, notice, ready} from './state/selectors';
import {AppHeader} from './components/AppHeader';
import {ServiceOverview} from './components/ServiceOverview';
import {AdapterPicker} from './components/AdapterPicker';
import {ProfileList} from './components/ProfileList';
import {LinkSummary} from './components/LinkSummary';
import {ManualProbe} from './components/ManualProbe';
import {PolicySummary} from './components/PolicySummary';
import {WindowDialogs} from './components/WindowDialogs';

export function App({runtime}: {runtime: SuWifiRuntime}) {
  const {state, actions} = useSuWifiController(runtime);
  const hint = notice(state);
  const installed = state.service?.installed;
  const footer = (
    <div className="operation-bar">
      <Button variant="ghost" icon={<Power size={15} />} disabled={!canRemove(state)}
        onClick={actions.requestRemove}>停用并卸载服务</Button>
      <span>关闭窗口不影响后台服务</span>
      <Button variant="primary" size="lg" disabled={!canDeploy(state)} loading={state.busy}
        icon={installed ? <Save size={17} /> : <ShieldCheck size={17} />} onClick={actions.requestApply}>
        {state.serviceError ? '保存守护配置' : installed ? '保存并重启守护服务' : '启用开机守护服务'}
      </Button>
    </div>
  );
  return (
    <WorkbenchShell className="suwifi" titlebar={<AppHeader state={state} actions={actions} />} statusbar={footer}>
      <div className="workspace">
        <ServiceOverview state={state} />
        <AdapterPicker state={state} actions={actions} />
        <div className="workspace-body">
          <ProfileList state={state} actions={actions} />
          <aside className="observations" aria-label="网卡观测">
            <LinkSummary link={state.link} />
            <ManualProbe state={state} onProbe={actions.probe} />
            <PolicySummary settings={currentDraft(state)?.settings} disabled={!ready(state)} onEdit={actions.editAdvanced} />
          </aside>
        </div>
      </div>
      <Notice className="workspace-notice" tone={hint.tone} action={canClearMissing(state) &&
        <Button size="sm" onClick={actions.clearMissing}>清除缺失占位</Button>}>{hint.message}</Notice>
      {state.dialog && <WindowDialogs state={state} actions={actions} />}
    </WorkbenchShell>
  );
}
