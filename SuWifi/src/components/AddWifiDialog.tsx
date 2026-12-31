import {useEffect, useState} from 'react';
import {Badge, Button, Checkbox, Dialog, Notice, TextField} from '@sukit/primitives';
import {Eye, EyeOff, Lock, ShieldAlert, Wifi} from 'lucide-react';
import type {NearbyNetwork} from '../runtime/contracts';
import type {Controller} from '../state/controller';

export function nearbyAuthLabel(network: Pick<NearbyNetwork, 'auth' | 'security'>): string {
  if (network.security === 'open') return '开放网络（无加密）';
  if (network.security === 'enhancedOpen') return '增强开放网络 (OWE)';
  if (network.security === 'enterprise') return '企业认证 (802.1X)';
  if (network.auth === 'WPA3SAE') return 'WPA3 个人网络';
  if (network.auth === 'WPA2PSK') return 'WPA2 个人网络';
  if (network.auth === 'WPAPSK') return 'WPA 个人网络';
  return '受限无线制式';
}

function validateSecret(network: NearbyNetwork, secret: string): string | null {
  if (network.security !== 'personal') return null;
  if (!secret) return '请输入无线网络密码。';
  if (network.auth === 'WPA3SAE') {
    const ascii = secret.length >= 8 && secret.length <= 63 && /^[\x20-\x7E]+$/.test(secret);
    return ascii ? null : '请输入 8–63 位可打印 ASCII WPA3 无线密码。';
  }
  const hex64 = secret.length === 64 && /^[0-9a-fA-F]+$/.test(secret);
  const ascii = secret.length >= 8 && secret.length <= 63 && /^[\x20-\x7E]+$/.test(secret);
  return hex64 || ascii ? null : '请输入 8–63 位可打印 ASCII 无线密码（或 64 位十六进制密钥）。';
}

export function AddWifiDialog({
  network,
  overwriteProfileName,
  error,
  busy,
  radioOff,
  whitelistFull = false,
  readTimeout,
  actions,
}: {
  network: NearbyNetwork;
  overwriteProfileName?: string;
  error?: string;
  busy: boolean;
  radioOff: boolean;
  whitelistFull?: boolean;
  readTimeout?: string;
  actions: Controller;
}) {
  const isUpdate = Boolean(overwriteProfileName);
  const needsPassword = network.security === 'personal';
  const isOpen = network.security === 'open';
  const [passphrase, setPassphrase] = useState('');
  const [reveal, setReveal] = useState(false);
  const [whitelist, setWhitelist] = useState(!isOpen && !whitelistFull);
  const [touched, setTouched] = useState(false);
  const [pendingMode, setPendingMode] = useState<'save' | 'connect' | null>(null);

  useEffect(() => {
    if (whitelistFull && whitelist) setWhitelist(false);
  }, [whitelistFull, whitelist]);

  useEffect(() => {
    actions.setDialogDirty(needsPassword && passphrase.length > 0);
  }, [actions, needsPassword, passphrase]);

  useEffect(() => {
    if (!busy) setPendingMode(null);
  }, [busy]);

  const localError = touched ? validateSecret(network, passphrase) : null;
  const displayError = error ?? localError;
  const locked = busy || Boolean(readTimeout);

  function submit(connectNow: boolean) {
    setTouched(true);
    const invalid = validateSecret(network, passphrase);
    if (invalid || locked) return;
    setPendingMode(connectNow ? 'connect' : 'save');
    void actions.submitAddWifi({
      passphrase: needsPassword ? passphrase : '',
      allowOpen: isOpen,
      connectNow,
      whitelist,
    });
  }

  const tone = network.quality >= 60 ? 'positive' : network.quality >= 30 ? 'warning' : 'danger';

  return (
    <Dialog
      open
      className="add-wifi-dialog"
      title={isUpdate ? '更新无线网络配置' : '添加附近无线网络'}
      description={isUpdate
        ? `现场热点「${network.ssid}」加密方式已变更，重新输入无线密码即可覆盖更新原有配置「${overwriteProfileName}」。`
        : '将周围搜到的未保存热点写入 Windows 系统无线配置，并纳入上方已保存列表管理。'}
      dismissOnOutsidePointer={!busy && !(needsPassword && passphrase.length > 0)}
      onOpenChange={open => {
        if (!open && !busy) actions.closeDialog();
      }}
      footer={
        <div className="advanced-footer">
          {readTimeout && <Notice tone="warning">{readTimeout}</Notice>}
          <div className="dialog-actions">
            <Button disabled={busy} onClick={actions.closeDialog}>取消</Button>
            <Button
              variant="secondary"
              disabled={locked}
              loading={busy && pendingMode === 'save'}
              onClick={() => submit(false)}
            >
              {isUpdate ? '仅更新配置' : '仅保存到列表'}
            </Button>
            <Button
              variant="primary"
              disabled={locked || radioOff}
              loading={busy && pendingMode === 'connect'}
              onClick={() => submit(true)}
            >
              {isOpen ? '确认风险并连接' : isUpdate ? '更新并立即连接' : '保存并立即连接'}
            </Button>
          </div>
        </div>
      }
    >
      <div className="add-wifi-body">
        <div className="add-wifi-summary">
          <div className="add-wifi-title">
            <span className="add-wifi-icon">
              {isOpen ? <ShieldAlert size={18} /> : needsPassword ? <Lock size={17} /> : <Wifi size={18} />}
            </span>
            <div>
              <div className="add-wifi-ssid">
                <strong>{network.ssid}</strong>
                <Badge tone={isUpdate || isOpen ? 'warning' : 'neutral'}>{isUpdate ? '加密已变更' : '未保存'}</Badge>
              </div>
              <span className="add-wifi-meta">{nearbyAuthLabel(network)}</span>
            </div>
          </div>
          <div className="add-wifi-signal" data-tone={tone}>
            <span className="signal-bars" data-tone={tone} aria-hidden="true">
              {[0, 25, 50, 75].map(level => <i key={level} data-lit={network.quality > level} />)}
            </span>
            <b>{network.quality}%</b>
          </div>
        </div>

        {needsPassword && (
          <form
            className="add-wifi-form"
            onSubmit={event => {
              event.preventDefault();
              submit(!radioOff);
            }}
          >
            <TextField
              label="无线密码"
              name="wifiPassphrase"
              type={reveal ? 'text' : 'password'}
              value={passphrase}
              disabled={locked}
              autoFocus={false}
              autoComplete="off"
              spellCheck={false}
              placeholder="输入 8–63 位无线密码"
              error={displayError ?? undefined}
              hint="密码仅在内存一次性提交至 Windows 系统 WLAN 服务托管，SuWifi 不落盘保存或记录明文密码。"
              onChange={event => {
                setPassphrase(event.target.value);
                if (touched && !event.target.value) setTouched(false);
              }}
              trailing={
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={locked || !passphrase.length}
                  aria-label={reveal ? '隐藏无线密码' : '显示无线密码'}
                  icon={reveal ? <EyeOff size={14} /> : <Eye size={14} />}
                  onClick={() => setReveal(v => !v)}
                >
                  {reveal ? '隐藏' : '显示'}
                </Button>
              }
            />
          </form>
        )}

        {isOpen && (
          <Notice tone="warning">
            「{network.ssid}」没有无线加密，附近设备可能旁听未加密流量。请确认网络可信后再添加。
          </Notice>
        )}

        {!needsPassword && displayError && (
          <Notice tone="danger">{displayError}</Notice>
        )}

        <label className="add-wifi-whitelist">
          <Checkbox
            checked={whitelist && !whitelistFull}
            disabled={locked || whitelistFull}
            label={whitelistFull ? '保存后同时勾选加入开机自动守护白名单（名额已满 128/128）' : '保存后同时勾选加入开机自动守护白名单'}
            onCheckedChange={checked => setWhitelist(Boolean(checked))}
          />
        </label>
      </div>
    </Dialog>
  );
}
