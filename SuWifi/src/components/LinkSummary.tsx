import {Badge, Tooltip} from '@sukit/primitives';
import {Wifi, WifiOff} from 'lucide-react';
import {pickPrimaryAddress} from '../domain/status';
import type {LinkSnapshot} from '../runtime/contracts';
import {linkLabel} from '../state/selectors';

function AddressValue({items}: {items: string[] | undefined}) {
  const {primary, extra} = pickPrimaryAddress(items);
  if (!primary) return <>—</>;
  const all = [primary, ...extra];
  return (
    <span className="address-summary">
      <span className="address-primary" title={primary}>{primary}</span>
      {extra.length > 0 && (
        <Tooltip content={
          <span className="address-tooltip-list">
            <span className="address-tooltip-title">全部地址（共 {all.length} 项）</span>
            {all.map(ip => <span key={ip} className="address-tooltip-item">{ip}</span>)}
          </span>
        }>
          <span className="address-more" tabIndex={0} aria-label={`另有 ${extra.length} 个网络地址`}>
            +{extra.length}
          </span>
        </Tooltip>
      )}
    </span>
  );
}

export function LinkSummary({link, error}: {link: LinkSnapshot | null; error: string | null}) {
  const connected = link?.connected;
  const quality = connected ? link.quality : null;
  const tone = quality == null ? 'unknown' : quality >= 60 ? 'positive' : quality >= 30 ? 'warning' : 'danger';
  const showSsid = Boolean(link?.ssid && link.ssid !== link.profileName);
  return (
    <section className="panel observation">
      <div className="card-heading">
        <h2>{connected ? <Wifi size={17} /> : <WifiOff size={17} />}当前关联</h2>
        <Badge dot tone={connected ? 'positive' : 'neutral'}>{linkLabel(link, error)}</Badge>
      </div>
      <div className="network-name">
        <strong title={[link?.profileName, showSsid ? link?.ssid : null].filter(Boolean).join(' · ') || undefined}>
          {link?.profileName ?? '—'}
        </strong>
        <b data-quality={tone}>{quality == null ? '—' : quality + '%'}</b>
      </div>
      <dl className="details">
        <dt>IP 地址</dt>
        <dd><AddressValue items={link?.addresses} /></dd>
        <dt>默认网关</dt>
        <dd><AddressValue items={link?.gateways} /></dd>
        {link?.radio === 'off' && (
          <>
            <dt>无线射频</dt>
            <dd className="problem">已关闭</dd>
          </>
        )}
      </dl>
    </section>
  );
}
