export interface DemoHost {
  id: string;
  name: string;
  address: string;
  user: string;
  port: number;
}

export interface DemoState {
  directory: string;
}

export interface DemoCommandResult {
  state: DemoState;
  lines: string[];
  clear?: boolean;
}

export function terminalText(value: string): string {
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, '');
}

function homeDirectory(host: DemoHost): string {
  const user = terminalText(host.user).replaceAll('/', '_') || 'developer';
  return `/home/${user}`;
}

export function initialDemoState(host: DemoHost): DemoState {
  return { directory: `${homeDirectory(host)}/projects` };
}

export function displayDirectory(directory: string, host: DemoHost): string {
  const home = homeDirectory(host);
  return directory === home || directory.startsWith(`${home}/`)
    ? `~${directory.slice(home.length)}`
    : directory;
}

function normalizePath(path: string, current: string, home: string): string {
  const expanded = path === '~' ? home : path.startsWith('~/') ? `${home}/${path.slice(2)}` : path;
  const absolute = expanded.startsWith('/') ? expanded : `${current}/${expanded}`;
  const parts: string[] = [];
  for (const part of absolute.split('/')) {
    if (part === '..') parts.pop();
    else if (part && part !== '.') parts.push(part);
  }
  return `/${parts.join('/')}`;
}

function directoryEntries(directory: string, host: DemoHost): string[] | undefined {
  const home = homeDirectory(host);
  const directories: Record<string, string[]> = {
    '/': ['home/', 'etc/', 'tmp/', 'usr/'],
    '/home': [`${home.slice('/home/'.length)}/`],
    '/etc': ['hostname', 'os-release'],
    '/tmp': [],
    '/usr': ['bin/', 'lib/'],
    '/usr/bin': [],
    '/usr/lib': [],
    [home]: ['projects/', 'datasets/', 'README.md'],
    [`${home}/projects`]: ['mesh-pipeline/', 'solver-tools/', 'README.md'],
    [`${home}/projects/mesh-pipeline`]: ['src/', 'inputs/', 'output/', 'README.md'],
    [`${home}/projects/mesh-pipeline/src`]: ['pipeline.py', 'config.json'],
    [`${home}/projects/mesh-pipeline/inputs`]: ['sample.step', 'surface.stl'],
    [`${home}/projects/mesh-pipeline/output`]: ['mesh.vtu', 'quality.json'],
    [`${home}/projects/solver-tools`]: ['scripts/', 'README.md'],
    [`${home}/projects/solver-tools/scripts`]: ['run.sh', 'inspect.py'],
    [`${home}/datasets`]: ['sample.stl', 'boundary.json'],
  };
  return directories[directory];
}

export function runDemoCommand(input: string, state: DemoState, host: DemoHost): DemoCommandResult {
  const command = terminalText(input).trim();
  const result = (lines: string[], nextState = state): DemoCommandResult => ({ lines, state: nextState });
  if (!command) return result([]);
  const [name, ...args] = command.split(/\s+/u);
  const home = homeDirectory(host);

  switch (name) {
    case 'help':
      return result([
        'SuTerm 演示终端 · 所有命令在本地模拟',
        '',
        '  pwd / ls / ll / cd <目录>    浏览演示文件目录',
        '  cat README.md              阅读项目说明',
        '  whoami / hostname / uname  查看演示主机信息',
        '  date / echo <文字>         日期与文字回显',
        '  status                     查看模拟资源状态',
        '  clear                      清空终端',
        '',
        '  ↑ ↓ 历史命令   Ctrl+C 取消输入   Ctrl+L 清屏',
      ]);
    case 'pwd':
      return result([state.directory]);
    case 'whoami':
      return result([terminalText(host.user)]);
    case 'hostname':
      return result([terminalText(host.name)]);
    case 'uname':
      return result([args.includes('-a')
        ? `Linux ${terminalText(host.name)} 6.8.0-demo x86_64 GNU/Linux (演示)`
        : 'Linux']);
    case 'date':
      return result([new Date().toLocaleString('zh-CN', { hour12: false })]);
    case 'echo':
      return result([command.slice(name.length).trimStart()]);
    case 'clear':
      return { state, lines: [], clear: true };
    case 'ls':
    case 'll': {
      const path = args.find(argument => !argument.startsWith('-'));
      const directory = path ? normalizePath(path, state.directory, home) : state.directory;
      const entries = directoryEntries(directory, host);
      if (!entries) return result([`ls: 无法访问 '${terminalText(path ?? '')}': 演示目录不存在`]);
      if (name === 'll' || args.some(argument => argument.includes('l') && argument.startsWith('-'))) {
        return result(entries.map(entry => `${entry.endsWith('/') ? 'drwxr-xr-x' : '-rw-r--r--'}  ${terminalText(host.user).padEnd(12)} ${entry.endsWith('/') ? '4096' : ' 824'}  Nov 10 09:30  ${entry}`));
      }
      return result(entries.length ? [entries.join('    ')] : []);
    }
    case 'cd': {
      const directory = normalizePath(args[0] ?? '~', state.directory, home);
      if (!directoryEntries(directory, host)) return result([`cd: ${terminalText(args[0] ?? '')}: 演示目录不存在`]);
      return result([], { directory });
    }
    case 'cat': {
      const path = normalizePath(args[0] ?? '', state.directory, home);
      if (path === '/etc/hostname') return result([terminalText(host.name)]);
      if (path === '/etc/os-release') return result(['NAME="Ubuntu"', 'VERSION="24.04 LTS (SuTerm Demo)"']);
      const parent = path.slice(0, path.lastIndexOf('/')) || '/';
      if (path.endsWith('/README.md') && directoryEntries(parent, host)?.includes('README.md')) {
        return result([
          '# Remote workspace',
          '',
          '欢迎来到 SuTerm SSH 工作台演示。',
          'mesh-pipeline/  网格处理项目示例',
          'solver-tools/   求解工具示例',
          '',
          '这里的目录、文件内容与主机状态均为模拟数据。',
          '试试 cd mesh-pipeline、ls 或 status。',
        ]);
      }
      return result([args[0] ? `cat: ${terminalText(args[0])}: 此文件没有演示内容` : '用法: cat README.md']);
    }
    case 'status':
      return result([
        `HOST     ${terminalText(host.name)} · ${terminalText(host.address)}:${host.port}`,
        'SYSTEM   Ubuntu 24.04 LTS · x86_64',
        'CPU      12%  /  16 cores',
        'MEMORY   3.2 GiB  /  32 GiB',
        'DISK     84 GiB   /  512 GiB',
        '',
        '以上为演示数据，未读取远程主机。',
      ]);
    default:
      return result([`${terminalText(name)}: 演示终端暂未提供此命令。输入 help 查看可用命令。`]);
  }
}
