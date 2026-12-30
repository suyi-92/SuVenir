import {Badge} from '@sukit/primitives';
import {Wifi, WifiOff} from 'lucide-react';
import type {LinkSnapshot} from '../runtime/contracts';
import {linkLabel} from '../state/selectors';

export function LinkSummary({link, error}: {link: LinkSnapshot | null; error: string | null}) {
  const connected = link?.connected;
  const quality = connected ? link.quality : null;
  const tone = quality == null ? 'unknown' : quality >= 60 ? 'positive' : quality >= 30 ? 'warning' : 'danger';
  return (
    <section className="panel observation">
      <div className="card-heading">
        <h2>{connected ? <Wifi size={18} /> : <WifiOff size={18} />}当前关联</h2>
        <Badge dot tone={connected ? 'positive' : 'neutral'}>{linkLabel(link, error)}</Badge>
      </div>
      <div className="network-name">
        <strong title={link?.ssid ?? undefined}>{link?.profileName ?? '—'}</strong>
        <b data-quality={tone}>{quality == null ? '—' : quality + '%'}</b>
      </div>
      <dl className="details">
        {link?.ssid && link.ssid !== link.profileName && <><dt>SSID</dt><dd>{link.ssid}</dd></>}
        <dt>IP 地址</dt><dd>{link?.addresses.join(' · ') || '—'}</dd>
        <dt>网关</dt><dd>{link?.gateways.join(' · ') || '—'}</dd>
        <dt>射频状态</dt><dd>{link?.radio === 'on' ? '开启' : link?.radio === 'off' ? '关闭' : '未知'}</dd>
      </dl>
    </section>
  );
}
