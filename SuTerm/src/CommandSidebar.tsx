import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button, EmptyState, IconButton, SearchField } from "@mono-ui/core";
import * as Menu from "@radix-ui/react-dropdown-menu";
import { Check, ChevronDown, ChevronRight, ListOrdered, Pencil, Pin } from "lucide-react";
import { commandApplies, searchCommands, type CommandRepositoryStore, type SavedCommand } from "./command-storage";
import { commandSortOptions, type QuickCommandTarget } from "./ShellCommands";
import { SuTermTooltip } from "./SuTermTooltip";
import "./ConnectionPanel.css";
import "./command-sidebar.css";

interface CommandSidebarProps {
  open: boolean;
  disabled: boolean;
  repository: CommandRepositoryStore;
  target: QuickCommandTarget | null;
  onSelect(command: SavedCommand, target: QuickCommandTarget, source: HTMLButtonElement): void;
  onEdit(command: SavedCommand | undefined, source: HTMLButtonElement): void;
  onManage(source: HTMLButtonElement): void;
}

const groupCollator = new Intl.Collator(undefined, { numeric: true });

function CommandGroup({ group, count, expanded, onToggle, children }: {
  group: string;
  count: number;
  expanded: boolean;
  onToggle(): void;
  children: ReactNode;
}) {
  const listId = useId();
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return <li className="connection-host-group">
    <div className="connection-group-heading">
      <Button variant="ghost" size="sm" fullWidth aria-expanded={expanded} aria-controls={listId} onClick={onToggle}>
        <span className="connection-group-label">
          <Chevron size={13} aria-hidden="true" />
          <span>{group || "未分组"}</span><small aria-hidden="true">{count}</small>
        </span>
      </Button>
    </div>
    <ul className="connection-host-list" id={listId} hidden={!expanded}>{children}</ul>
  </li>;
}

function CommandRow({ command, target, pinning, onSelect, onPin, onEdit }: {
  command: SavedCommand;
  target: QuickCommandTarget | null;
  pinning: boolean;
  onSelect(command: SavedCommand, target: QuickCommandTarget, source: HTMLButtonElement): void;
  onPin(command: SavedCommand): void;
  onEdit(command: SavedCommand, source: HTMLButtonElement): void;
}) {
  const enterPressed = useRef<{ command: SavedCommand; target: QuickCommandTarget } | null>(null);
  const applicable = target !== null && commandApplies(command, target);
  const pinLabel = `${command.pinned ? "取消置顶" : "置顶"}「${command.name}」`;
  const editLabel = `编辑「${command.name}」`;
  const fillLabel = !target ? "请先连接 SSH 终端" : !applicable ? "当前主机不在此命令适用范围内" : "填入当前 SSH 终端";
  return <li className="host-row command-sidebar-row">
    <div className="host-row-action" title={applicable ? command.name : fillLabel}>
      <Button size="sm" variant="ghost" fullWidth disabled={!applicable} aria-description={fillLabel}
        onBlur={() => { enterPressed.current = null; }} onKeyDown={event => {
          if (event.key !== "Enter") return;
          event.preventDefault();
          // Let Enter finish on this button before filling and focusing the terminal.
          if (!event.repeat) enterPressed.current = applicable && !event.nativeEvent.isComposing && event.keyCode !== 229
            && event.currentTarget.ownerDocument.activeElement === event.currentTarget
            ? { command, target } : null;
        }} onKeyUp={event => {
          if (event.key !== "Enter") return;
          const armed = enterPressed.current;
          enterPressed.current = null;
          event.preventDefault();
          if (applicable && armed?.command === command && !event.nativeEvent.isComposing && event.keyCode !== 229
            && armed.target.sessionId === target.sessionId && armed.target.attempt === target.attempt
            && armed.target.paneId === target.paneId && armed.target.hostId === target.hostId && armed.target.group === target.group) {
            event.currentTarget.click();
          }
        }} onClick={event => { if (applicable) onSelect(command, target, event.currentTarget); }}>
        <span className="host-row-content">
          <span className="host-row-name">{command.name}</span>
        </span>
      </Button>
    </div>
    <SuTermTooltip content={pinLabel}>
      <Button size="sm" variant="ghost" data-icon-only aria-label={pinLabel} aria-pressed={command.pinned}
        aria-disabled={pinning || undefined} onClick={() => { if (!pinning) onPin(command); }}>
        <Pin size={14} aria-hidden="true" />
      </Button>
    </SuTermTooltip>
    <SuTermTooltip content={editLabel}>
      <Button size="sm" variant="ghost" data-icon-only aria-label={editLabel} aria-haspopup="dialog"
        disabled={pinning} onClick={event => onEdit(command, event.currentTarget)}>
        <Pencil size={14} aria-hidden="true" />
      </Button>
    </SuTermTooltip>
  </li>;
}

export function CommandSidebar({ open, disabled, repository, target, onSelect, onEdit, onManage }: CommandSidebarProps) {
  const saved = useSyncExternalStore(repository.subscribe, repository.getSnapshot);
  const sortOrder = useSyncExternalStore(repository.subscribe, repository.getSortOrder);
  const [query, setQuery] = useState("");
  const [sortOpen, setSortOpen] = useState(false);
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [searchCollapsed, setSearchCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [pinning, setPinning] = useState(false);
  const [pinError, setPinError] = useState("");
  const pendingPin = useRef(false);
  const listScroll = useRef(0);
  const bindList = useCallback((list: HTMLDivElement | null) => {
    if (!list) return;
    list.scrollTop = listScroll.current;
    return () => { listScroll.current = list.scrollTop; };
  }, []);
  const filtering = query.trim() !== "";
  const blocked = !open || disabled;
  const ready = saved.status === "ready";
  const visible = useMemo(() => searchCommands(saved.commands, query, "", sortOrder), [saved.commands, query, sortOrder]);
  const groups = useMemo(() => {
    const grouped = new Map<string, SavedCommand[]>();
    for (const command of visible) {
      const group = command.group.trim();
      const commands = grouped.get(group);
      if (commands) commands.push(command);
      else grouped.set(group, [command]);
    }
    const order = [...new Set(saved.commands.map(command => command.group.trim()))];
    if (sortOrder === "group") order.sort((left, right) => Number(!left) - Number(!right) || groupCollator.compare(left, right));
    return order.flatMap(group => {
      const commands = grouped.get(group);
      return commands ? [{ group, commands }] : [];
    });
  }, [saved.commands, visible, sortOrder]);

  useEffect(() => { if (blocked) setSortOpen(false); }, [blocked]);

  function changeSort(value: string) {
    const option = commandSortOptions.find(([order]) => order === value);
    if (option) repository.setSortOrder(option[0]);
  }

  function toggleGroup(group: string) {
    const update = filtering ? setSearchCollapsed : setCollapsed;
    update(current => {
      const next = new Set(current);
      if (next.has(group)) next.delete(group);
      else next.add(group);
      return next;
    });
  }

  async function togglePin(command: SavedCommand) {
    if (pendingPin.current || blocked || !ready) return;
    pendingPin.current = true;
    setPinning(true);
    setPinError("");
    try {
      const commands = saved.commands.map(item => item.id === command.id ? { ...item, pinned: !item.pinned } : item);
      const result = await repository.save(commands, saved.raw);
      if (!result.ok) {
        if (result.snapshot.raw !== saved.raw) repository.reload();
        setPinError(result.message);
      }
    } catch (error) {
      setPinError(error instanceof Error ? error.message : String(error));
    } finally {
      pendingPin.current = false;
      setPinning(false);
    }
  }

  return <aside id="commands-panel" className="connection-browser command-sidebar" aria-label="常用指令面板" hidden={!open} inert={disabled}>
    {open && <>
      <header className="connection-browser-heading">
        <h1>常用指令</h1>
        <Menu.Root open={!blocked && sortOpen} onOpenChange={setSortOpen}>
          <SuTermTooltip content="排序命令" disabled={sortOpen}>
            <Menu.Trigger asChild data-ui-popup-trigger="">
              <Button size="sm" variant="ghost" data-icon-only aria-label="排序命令" disabled={!ready}>
                <ListOrdered size={15} aria-hidden="true" />
              </Button>
            </Menu.Trigger>
          </SuTermTooltip>
          <Menu.Portal>
            <Menu.Content className="ui-action-menu ui-dropdown-menu ui-scroll-area" data-ui-menu-content="" data-ui-primitive="dropdown-menu"
              align="end" sideOffset={6} collisionPadding={12} loop>
              <Menu.RadioGroup aria-label="命令排序方式" value={sortOrder} onValueChange={changeSort}>
                {commandSortOptions.map(([value, label]) => <Menu.RadioItem key={value} value={value} className="ui-menu-item">
                  <span className="command-sidebar-sort-indicator"><Menu.ItemIndicator><Check size={14} aria-hidden="true" /></Menu.ItemIndicator></span>
                  <span>{label}</span>
                </Menu.RadioItem>)}
              </Menu.RadioGroup>
            </Menu.Content>
          </Menu.Portal>
        </Menu.Root>
        <SuTermTooltip content="新建命令">
          <IconButton icon="plus" size="sm" label="新建命令" aria-haspopup="dialog" disabled={!ready || pinning} onClick={event => onEdit(undefined, event.currentTarget)} />
        </SuTermTooltip>
        <SuTermTooltip content="管理命令">
          <IconButton icon="more" size="sm" label="管理命令" aria-haspopup="dialog" disabled={pinning} onClick={event => onManage(event.currentTarget)} />
        </SuTermTooltip>
      </header>
      <div className="connection-browser-filters">
        <SearchField label="搜索命令" placeholder="搜索命令" value={query} onValueChange={value => {
          setQuery(value);
          setSearchCollapsed(new Set());
        }} />
      </div>
      <div className="connection-browser-results" role="status" aria-label="匹配命令数量">
        匹配 {visible.length} 条命令，共 {saved.commands.length} 条
      </div>
      <div className="connection-browser-results-area">
        {pinError && <p className="command-sidebar-error" role="alert">{pinError}</p>}
        <div className="connection-list-frame" data-framed={visible.length > 0 || undefined}>
          <div className="connection-browser-list ui-scroll-area" ref={bindList}>
            {visible.length > 0 ? <ul className="connection-host-list" aria-label="命令列表">
              {groups.map(({ group, commands }) => {
                const expanded = !(filtering ? searchCollapsed : collapsed).has(group);
                return <CommandGroup key={group} group={group} count={commands.length} expanded={expanded} onToggle={() => toggleGroup(group)}>
                  {expanded && commands.map(command => <CommandRow key={command.id} command={command} target={target} pinning={pinning}
                    onSelect={onSelect} onPin={item => void togglePin(item)} onEdit={onEdit} />)}
                </CommandGroup>;
              })}
            </ul> : <EmptyState title={!ready ? "命令仓库不可用" : filtering ? "没有匹配的命令" : "暂无命令"}
              icon="code" description={!ready ? saved.message : filtering ? "试试其他关键词。" : "从右上角新建命令。"} />}
          </div>
        </div>
      </div>
      <footer className="hosts-page-footer">
        <span aria-label="命令数量">{filtering ? `${visible.length} / ${saved.commands.length}` : saved.commands.length} 条命令</span>
        <span aria-live="polite">{target ? "填入当前 SSH 终端" : "请先连接 SSH 终端"}</span>
      </footer>
    </>}
  </aside>;
}
