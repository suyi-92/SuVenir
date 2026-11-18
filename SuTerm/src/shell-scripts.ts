import type { ShellKind } from "./shell-integration";

export async function loadShellIntegrationScript(shell: ShellKind): Promise<string> {
  const scripts = {
    bash: () => import("./shell-scripts/bash.sh?raw"),
    zsh: () => import("./shell-scripts/zsh.sh?raw"),
    fish: () => import("./shell-scripts/fish.fish?raw"),
    nushell: () => import("./shell-scripts/nushell.nu?raw"),
    powershell: () => import("./shell-scripts/powershell.ps1?raw"),
  };
  return (await scripts[shell]()).default;
}
