import type {
  AdapterInfo, AppError, ApplyRequest, Candidate, CloseAction, ConfigBaseline, DiagnosticsRequest, DiagnosticsSnapshot,
  Health, LinkSnapshot, NearbyNetwork, ProfileInfo, RemoveRequest, ScanResult, ServiceSnapshot, Settings,
} from '../runtime/contracts.ts';
import type {Confirmation} from '../domain/deployment.ts';

export type AdapterGuid = string;

export function profileKey(adapterGuid: AdapterGuid, profileName: string): string {
  return JSON.stringify([adapterGuid.toLowerCase(), profileName]);
}

export interface ProfileRow {
  rowId: string;
  profile: ProfileInfo;
  checked: boolean;
  identityChanged: boolean;
  pendingOpen: boolean;
  signalSsid: string | null;
  scanStale: boolean;
  live: number | null;
  scanned: number | null;
  liveAt: number;
  staleAt: number;
}

export interface AdapterDraft {
  edited: boolean;
  initialOrder: string[];
  settings: Settings;
  baselineProfiles: Candidate[];
  lastProfiles: ProfileInfo[];
  order: string[];
  rows: ProfileRow[];
  hasScanned: boolean;
  scanInvalidated: boolean;
  reservedMissing: string[];
  confirmedMissing: string[];
  clearedMissing: string[];
  changedIdentities: Set<string>;
  activeRow: string | null;
}

export type WindowDialog =
  | {kind: 'connect'; rowId: string; adapterGuid: string; name: string; ssid: string; ssidHex: string; authTag: string}
  | {kind: 'addWifi'; adapterGuid: string; network: NearbyNetwork; overwriteProfileName?: string; error?: string}
  | {
      kind: 'forgetWifi';
      adapterGuid: string;
      rowId: string;
      profileName: string;
      ssid: string;
      isCurrent: boolean;
      isChecked: boolean;
      isSavedInService: boolean;
      error?: string;
    }
  | {kind: 'advanced'; settings: Settings}
  | {kind: 'apply'; request: ApplyRequest; steps: Confirmation[]; total: number}
  | {kind: 'remove'; request: RemoveRequest}
  | {kind: 'reload'}
  | {kind: 'failure'; error: AppError}
  | {kind: 'diagnostics'; request: DiagnosticsRequest; result?: DiagnosticsSnapshot; error?: AppError; refreshing?: boolean};

export interface Hint {
  tone: 'info' | 'warning' | 'positive' | 'danger';
  message: string;
  rowId?: string;
  connection?: string;
  windowError?: boolean;
  localCancel?: boolean;
  transient?: boolean;
  deployment?: 'apply' | 'remove';
  transactionWarning?: string;
}

export interface ProbeResult {
  health: Health;
  elapsedMs: number;
  time: string;
}

export interface WindowState {
  closeAction: CloseAction;
  closeIntent: 'idle' | 'deferred' | 'confirm';
  inTray: boolean;
  connecting: string | null;
  addingWifi: boolean;
  forgettingWifi: boolean;
  saved: Readonly<Settings> | null;
  unverifiedApplied: Readonly<Settings> | null;
  baseline: ConfigBaseline;
  selectedAdapter: AdapterGuid | null;
  displayedAdapter: AdapterGuid | null;
  drafts: Map<AdapterGuid, AdapterDraft>;
  explicitlyUnchecked: Set<string>;
  pendingOpen: Set<string>;
  dirty: boolean;
  externalChange: boolean;
  readFailed: boolean;
  configCorrupted: boolean;
  busy: boolean;
  deploying: boolean;
  inheritedDeploying: boolean;
  reconciling: boolean;
  closingWindow: boolean;
  busyKind: 'apply' | 'remove' | null;
  listGeneration: number;
  adapters: AdapterInfo[];
  refreshing: boolean;
  adapterError: string | null;
  adapterListError: boolean;
  readTimeout: string | null;
  link: LinkSnapshot | null;
  linkCurrent: boolean;
  linkObserved: boolean;
  lastLinkMode: 'none' | 'connected' | 'disconnected' | 'radioOff';
  lastNetwork: Pick<LinkSnapshot, 'profileName' | 'ssid'> | null;
  linkError: string | null;
  scan: ScanResult | null;
  scanInvalidatedByAdapter: Record<string, true>;
  scanInvalidatedAtByAdapter: Record<string, number>;
  observedProfileIdentities: Record<string, string>;
  unverifiedSignalProfiles: Record<string, true>;
  staleSignalSsids: Record<string, {ssid: string | null; stale: boolean}>;
  verifiedSignalSsids: Record<string, string | null>;
  probeGeneration: number;
  probeObservation: number;
  lastOfflineObservation: number;
  probe: ProbeResult | null;
  probing: boolean;
  probeError: string | null;
  service: ServiceSnapshot | null;
  serviceError: boolean;
  hint: Hint | null;
  dialog: WindowDialog | null;
  dialogDirty: boolean;
}
