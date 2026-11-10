export interface Host {
  id: string;
  name: string;
  address: string;
  port: number;
  user: string;
  group: string;
  note: string;
}

export const hostStorageKey = 'suterm.hosts.v1';

export const demoHosts: Host[] = [
  {id: 'mesh-dev', name: 'mesh-dev', address: '192.0.2.12', port: 22, user: 'suyi', group: '开发环境', note: '网格开发与日常调试'},
  {id: 'build-server', name: 'build-server', address: '192.0.2.18', port: 22, user: 'suyi', group: '开发环境', note: '项目编译与构建'},
  {id: 'gpu-node', name: 'gpu-node', address: '198.51.100.25', port: 22, user: 'compute', group: '计算节点', note: 'GPU 计算与任务观察'},
  {id: 'cpu-node', name: 'cpu-node', address: '198.51.100.32', port: 2202, user: 'compute', group: '计算节点', note: 'CPU 计算节点'},
  {id: 'jump-host', name: 'jump-host', address: '203.0.113.10', port: 22, user: 'admin', group: '其他', note: '跳板机配置示例'},
];

export function isHost(value: unknown): value is Host {
  if (!value || typeof value !== 'object') return false;
  const host = value as Record<string, unknown>;
  return ['id', 'name', 'address', 'user', 'group', 'note'].every(key => typeof host[key] === 'string')
    && ['id', 'name', 'address', 'user', 'group'].every(key => (host[key] as string).trim().length > 0)
    && Number.isInteger(host.port) && Number(host.port) > 0 && Number(host.port) <= 65535;
}

export function sshCommand(host: Host): string {
  const destination = `${host.user}@${host.address}`;
  const quoted = `'${destination.replaceAll("'", "''")}'`;
  return `ssh -p ${host.port} ${quoted}`;
}
