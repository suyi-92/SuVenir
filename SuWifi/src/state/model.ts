import type {
  AdapterInfo, AppError, ApplyRequest, ConfigBaseline, DiagnosticsRequest, DiagnosticsSnapshot,
  Health, LinkSnapshot, ProfileInfo, RemoveRequest, ScanResult, ServiceSnapshot, Settings,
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
  live: number | null;
  scanned: number | null;
  liveAt: number;
}

export interface AdapterDraft {
  settings: Settings;
  order: string[];
  rows: ProfileRow[];
  reservedMissing: string[];
  confirmedMissing: string[];
  changedIdentities: Set<string>;
  activeRow: string | null;
}

export type WindowDialog =
  | {kind: 'advanced'; settings: Settings}
  | {kind: 'apply'; request: ApplyRequest; steps: Confirmation[]}
  | {kind: 'remove'; request: RemoveRequest}
  | {kind: 'reload'}
  | {kind: 'failure'; error: AppError}
  | {kind: 'diagnostics'; request: DiagnosticsRequest; result?: DiagnosticsSnapshot; error?: AppError};

export interface Hint {
  tone: 'info' | 'warning' | 'positive' | 'danger';
  message: string;
}

export interface ProbeResult {
  health: Health;
  elapsedMs: number;
  time: string;
}

export interface WindowState {
  saved: Readonly<Settings> | null;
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
  listGeneration: number;
  adapters: AdapterInfo[];
  refreshing: boolean;
  adapterError: string | null;
  link: LinkSnapshot | null;
  linkError: string | null;
  scan: ScanResult | null;
  probe: ProbeResult | null;
  probing: boolean;
  probeError: string | null;
  service: ServiceSnapshot | null;
  serviceError: boolean;
  hint: Hint | null;
  dialog: WindowDialog | null;
}
