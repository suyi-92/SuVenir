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
  description: string;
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
  state?: 'connected' | 'disconnected' | 'transitioning' | 'unknown';
  connected: boolean;
  profileName: string | null;
  ssid: string | null;
  ssidHex?: string | null;
  quality: number | null;
  addresses: string[];
  gateways: string[];
  radio: 'on' | 'off' | 'unknown';
}

export interface ConnectRequest {
  ticket: Ticket;
  profileName: string;
  ssidHex: string;
  authTag: string;
  allowOpen: boolean;
}

export interface ConnectResult {
  adapterGuid: string;
  profileName: string;
  connected: boolean;
  detail: string;
  link: LinkSnapshot;
}

export type NearbySecurity = 'personal' | 'open' | 'enhancedOpen' | 'enterprise' | 'unsupported';

export interface NearbyNetwork {
  ssid: string;
  ssidHex: string;
  auth: string;
  cipher: string;
  security: NearbySecurity;
  quality: number;
  connectable: boolean;
}

export interface AddProfileRequest {
  ticket: Ticket;
  ssidHex: string;
  auth: string;
  cipher: string;
  passphrase?: string;
  allowOpen?: boolean;
  autoConnect?: boolean;
  overwriteProfileName?: string;
}

export interface AddProfileResult {
  adapterGuid: string;
  profile: ProfileInfo;
  userOnly: boolean;
  detail: string;
}

export interface ForgetProfileRequest {
  ticket: Ticket;
  profileName: string;
}

export interface ForgetProfileResult {
  adapterGuid: string;
  profileName: string;
  existed: boolean;
  detail: string;
  link?: LinkSnapshot;
}

export type ScanState = 'fresh' | 'cached' | 'unconfirmedCache' | 'denied' | 'failed' | 'cooldown';
export interface ScanResult {
  adapterGuid: string;
  state: ScanState;
  quality: Record<string, number>;
  nearby?: NearbyNetwork[];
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
export type CloseAction = 'tray' | 'exit';
export interface TrayState {
  serviceSummary: string;
  linkSummary: string;
  closeAction: CloseAction;
  protectClose?: boolean;
}
export interface LifecycleSnapshot {
  deploying: boolean;
}
export interface UiPreferences {
  preset: ThemePreset;
  mode: ThemeMode;
  closeAction?: CloseAction;
  revision?: number;
}
export interface WindowFrameRequest {
  theme: 'light' | 'dark' | null;
  background: number | null;
  foreground: number | null;
}
export interface WindowControls {
  minimize(): Promise<void>;
  toggleMaximize(): Promise<boolean>;
  isMaximized(): Promise<boolean>;
  startDragging(): Promise<void>;
  onMaximizedChanged(listener: (maximized: boolean) => void): Promise<() => void>;
}
export type Job = 'config' | 'adapters' | 'profiles' | 'link' | 'connect' | 'addProfile' | 'forgetProfile' | 'probe' | 'scan' | 'status';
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
  readConfig(ticket?: Ticket): Promise<ConfigSnapshot>;
  listAdapters(ticket: Ticket): Promise<AdapterInfo[]>;
  listProfiles(ticket: Ticket): Promise<ProfileInfo[]>;
  readLink(ticket: Ticket): Promise<LinkSnapshot>;
  connectProfile(request: ConnectRequest): Promise<ConnectResult>;
  addWifiProfile?(request: AddProfileRequest): Promise<AddProfileResult>;
  forgetWifiProfile?(request: ForgetProfileRequest): Promise<ForgetProfileResult>;
  scanSignals(ticket: Ticket, fresh: boolean, passive?: boolean): Promise<ScanResult>;
  probe(ticket: Ticket, policy: ProbePolicy): Promise<Health>;
  readStatus(ticket: Ticket): Promise<ServiceSnapshot>;
  readDiagnostics(request: DiagnosticsRequest): Promise<DiagnosticsSnapshot>;
  validateApply(request: ApplyRequest): Promise<ValidationResult>;
  apply(request: ApplyRequest): Promise<DeploymentResult>;
  remove(request: RemoveRequest): Promise<DeploymentResult>;
  readUiPreferences(): Promise<UiPreferences | null>;
  saveUiPreferences(preferences: UiPreferences, sequence?: number): Promise<void>;
  syncWindowFrame(req: WindowFrameRequest): Promise<void>;
  windowControls?: WindowControls;
  syncTrayState?(req: TrayState): Promise<void>;
  hideToTray?(): Promise<void>;
  restoreWindow?(): Promise<void>;
  onCloseRequested?(prevent: (forceExit?: boolean) => boolean, change: (action: CloseAction) => void): Promise<() => void>;
  destroyWindow?(): Promise<void>;
  readLifecycleState?(): Promise<LifecycleSnapshot>;
  cancel(ticket: Ticket): Promise<void>;
  dispose(): void;
}
