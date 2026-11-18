export interface ShellDirectorySource {
  sessionId: string;
  hostId: string;
  attempt: number;
  channelId: string;
  transportId: string;
  epoch: string;
  cwd: string;
  generation?: string;
}
export function validShellDirectory(path: string): boolean {
  return path.length > 0 && path.length <= 16384 && !path.includes("\0") && (/^\//u.test(path) || /^[A-Za-z]:[\\/]/u.test(path));
}
export function shellDirectoryBinding(source: ShellDirectorySource): string {
  return JSON.stringify([source.sessionId, source.hostId, source.attempt, source.channelId, source.transportId, source.epoch, source.generation]);
}
