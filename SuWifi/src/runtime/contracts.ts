import type {ThemeMode, ThemePreset} from '@sukit/tokens';

export type ProbeProtocol = 'Tls' | 'Https' | 'Tcp';
export type ProbeScope = 'Internet' | 'Lan';
export type AddressFamilyPolicy = 'Any' | 'IPv4Only' | 'IPv6Only';
export type ProbePreset = 'China' | 'Global' | 'Custom';

export interface ProbeTarget {
  protocol: ProbeProtocol;
  host: string;
  port: number;
  sniHost?: string;
  path?: string;
  expectedStatus: number;
  explicitScope?: ProbeScope;
}

export interface ProbePolicy {
  preset: ProbePreset;
  family: AddressFamilyPolicy;
  targets: ProbeTarget[];
}

export interface Candidate {
  name: string;
  ssidHex?: string;
  authTag?: string;
  allowOpen: boolean;
}

export interface Settings extends ProbePolicy {
  adapter: string;
  bySignal: boolean;
  interval: number;
  failures: number;
  joinSeconds: number;
  roundDelay: number;
  profiles: Candidate[];
}

export type ConfigBaseline =
  | {kind: 'missing'}
  | {kind: 'valid'; generation: string}
  | {kind: 'corrupt'}
  | {kind: 'unreadable'; reason: string};

export interface ConfigSnapshot {
  baseline: ConfigBaseline;
  settings: Settings | null;
}

export interface AdapterInfo {
  adapterGuid: string;
  name: string;
  connected: boolean;
  offline: boolean;
}

export type ProfileAvailability = 'available' | 'locked' | 'missing' | 'unreadable';

export interface ProfileInfo {
  name: string;
  ssid: string;
  ssidHex: string;
  auth: string;
  authTag: string;
  userOnly: boolean;
  canConnect: boolean;
  hasKey: boolean;
  open: boolean;
  machineAuth: boolean;
  userAuth: boolean;
  metadataError: number;
  availability: ProfileAvailability;
}

export interface LinkSnapshot {
  adapterGuid: string;
  connected: boolean;
  profileName: string | null;
  ssid: string | null;
  quality: number | null;
  addresses: string[];
  gateways: string[];
  radio: 'on' | 'off' | 'unknown';
}

export type ScanState = 'fresh' | 'cached' | 'unconfirmedCache' | 'denied' | 'failed';
export interface ScanResult {
  adapterGuid: string;
  state: ScanState;
  quality: Record<string, number>;
  notice: string;
}

export interface Health {
  online: boolean;
  scope: ProbeScope;
  detail: string;
  endpoint?: string;
  family?: 'IPv4' | 'IPv6';
  protocol?: ProbeProtocol;
}

export interface ServiceSnapshot {
  reportedAt?: string;
  ageSeconds?: number;
  installed: boolean;
  running: boolean;
  automatic: boolean;
  validation: 'unknown' | 'pending' | 'passed' | 'review';
  target: 'unknown' | 'reachable' | 'unreachable' | 'recovering';
  targetScope: ProbeScope | null;
  stateText: string;
  detail: string;
  stale: boolean;
  staleAfterSeconds: number;
  hasLog: boolean;
}

export interface DiagnosticsRequest {
  source: 'status' | 'events' | 'previousEvents' | 'setup';
  transactionId?: string;
}
export interface DiagnosticsSnapshot extends DiagnosticsRequest {
  text: string;
  truncated: boolean;
}
export interface RemoveRequest {
  baseline: ConfigBaseline;
}
export interface ApplyRequest extends RemoveRequest {
  settings: Settings;
}
export interface ValidationResult {
  commandLength: number;
  settings: Settings;
}
export interface DeploymentResult {
  transactionId: string;
  baseline: ConfigBaseline;
  warnings: string[];
}
export interface UiPreferences {
  preset: ThemePreset;
  mode: ThemeMode;
}
export type Job = 'adapters' | 'profiles' | 'link' | 'probe' | 'scan' | 'status';
export interface Ticket {
  job: Job;
  adapterGuid: string | null;
  generation: number;
  seq: number;
}
export interface AppError {
  kind: string;
  message: string;
  win32Code?: number;
  transactionId?: string;
  field?: string;
  targetIndex?: number;
}

export interface SuWifiRuntime {
  readConfig(): Promise<ConfigSnapshot>;
  listAdapters(ticket: Ticket): Promise<AdapterInfo[]>;
  listProfiles(ticket: Ticket): Promise<ProfileInfo[]>;
  readLink(ticket: Ticket): Promise<LinkSnapshot>;
  scanSignals(ticket: Ticket, fresh: boolean): Promise<ScanResult>;
  probe(ticket: Ticket, policy: ProbePolicy): Promise<Health>;
  readStatus(ticket: Ticket): Promise<ServiceSnapshot>;
  readDiagnostics(request: DiagnosticsRequest): Promise<DiagnosticsSnapshot>;
  validateApply(request: ApplyRequest): Promise<ValidationResult>;
  apply(request: ApplyRequest): Promise<DeploymentResult>;
  remove(request: RemoveRequest): Promise<DeploymentResult>;
  readUiPreferences(): Promise<UiPreferences>;
  saveUiPreferences(preferences: UiPreferences): Promise<void>;
  cancel(ticket: Ticket): Promise<void>;
  dispose(): void;
}
