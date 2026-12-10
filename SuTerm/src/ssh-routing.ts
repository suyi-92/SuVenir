export type ConnectionRoute =
  | { mode: "direct" }
  | { mode: "proxy"; command: string }
  | { mode: "jump"; chain: string[] };

export const localProxyCommand = '"C:/Program Files/Git/mingw64/bin/connect.exe" -S 127.0.0.1:7890 %h %p';

export function jumpAlias(hop: string): string {
  const host = hop.replace(/^ssh:\/\//u, "").split("@").at(-1) ?? "";
  return (host.startsWith("[") ? host.slice(1).split("]")[0] : host.split(":")[0]).toLowerCase();
}

export function routeError(route: ConnectionRoute, alias: string, routes: ReadonlyMap<string, ConnectionRoute>): string | null {
  if (route.mode === "proxy" && (!route.command.trim() || /[\u0000-\u001f\u007f]/u.test(route.command)
    || route.command.length > 8192 || route.command.trim().toLowerCase() === "none")) return "请填写完整的 ProxyCommand。";
  if (route.mode !== "jump") return null;
  if (!route.chain.length || route.chain.length > 16 || new Set(route.chain.map(jumpAlias)).size !== route.chain.length) return "请选择 1–16 个不同的跳板主机。";
  const graph = new Map([...routes].map(([key, value]) => [key.toLowerCase(), value]));
  graph.set(alias.toLowerCase(), route);
  const visiting: string[] = [], done = new Set<string>();
  function visit(name: string): string | null {
    if (visiting.includes(name)) return `跳板循环依赖：${[...visiting.slice(visiting.indexOf(name)), name].join(" → ")}`;
    if (done.has(name)) return null;
    visiting.push(name);
    const current = graph.get(name);
    if (current?.mode === "jump") for (const hop of current.chain) {
      const target = jumpAlias(hop);
      if (!graph.has(target)) return `跳板 ${hop} 没有对应的 Host 声明，请先创建或重新载入。`;
      const error = visit(target); if (error) return error;
    }
    visiting.pop(); done.add(name); return null;
  }
  return visit(alias.toLowerCase());
}

export function affectedAliases(alias: string, routes: ReadonlyMap<string, ConnectionRoute>): Set<string> {
  const result = new Set([alias.toLowerCase()]);
  let previous = 0;
  while (previous !== result.size) {
    previous = result.size;
    for (const [name, route] of routes) if (route.mode === "jump" && route.chain.some(hop => result.has(jumpAlias(hop)))) result.add(name.toLowerCase());
  }
  return result;
}

export function routeLabel(route?: ConnectionRoute): string {
  return !route ? "沿用 SSH 配置" : route.mode === "direct" ? "直连" : route.mode === "proxy" ? "代理" : `跳板 ${route.chain.join(" → ")}`;
}

/** Three-way merge only fields edited by the user; unrelated disk edits always survive. */
export function mergeConfigFields<T extends object>(base: T, draft: T, latest: T, keys: readonly (keyof T)[], overwrite = false): {value: T; conflicts: string[]} {
  const value = {...draft}, conflicts: string[] = [];
  for (const key of keys) {
    const userChanged = JSON.stringify(draft[key]) !== JSON.stringify(base[key]);
    const diskChanged = JSON.stringify(latest[key]) !== JSON.stringify(base[key]);
    if (userChanged && diskChanged && JSON.stringify(draft[key]) !== JSON.stringify(latest[key]) && !overwrite) conflicts.push(String(key));
    if (!userChanged) value[key] = latest[key];
  }
  return {value, conflicts};
}
