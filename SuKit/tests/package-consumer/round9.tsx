import React, {useRef, useState} from 'react';
import {
  Button, Checkbox, IconButton, LogView, ResizablePanels, Stack, TaskList, Text,
  type LogEntry, type LogViewProps, type TaskAction, type TaskListItem,
  type TaskListProps, type TaskStatus,
} from '@mono-ui/core';

const statuses: readonly TaskStatus[] = Object.freeze(['queued', 'running', 'succeeded', 'failed', 'cancelled']);
const allActions: readonly TaskAction[] = Object.freeze(['cancel', 'retry', 'view']);
const initialTasks: readonly TaskListItem[] = Object.freeze(statuses.map(status => Object.freeze({
  id: status, title: `包内任务 ${status}`, status, actions: allActions,
  ...(status === 'running' ? {progress: Object.freeze({value: 100})} : {}),
  ...(status === 'failed' ? {error: '包内持久任务错误：等待接受重试，长中文说明不会因一次点击提前消失。'} : {}),
})));
const rawText = '<script>window.__monoLogExecuted = true</script> "引号" \\路径\n第二行\u001b[31m纯文本';
const logs = (count: number, prefix = 'a'): readonly LogEntry[] => Object.freeze(Array.from({length: count}, (_, index) => Object.freeze({
  id: `${prefix}-${index}`, timestamp: `合成时间 ${index}`, level: index % 2 ? 'warning' as const : 'info' as const,
  message: index === 0 ? rawText : `包内日志 ${prefix}-${index}：合成记录与连续EnglishTextWithoutBreak0123456789，用于真实局部滚动和换行。`,
})));

// The only component source is the physically installed @mono-ui/core archive.
// Frozen snapshots ensure public rendering never mutates consumer-owned data.
export function Round9Sample() {
  const [tasks, setTasks] = useState(initialTasks);
  const [taskRequests, setTaskRequests] = useState<readonly [string, TaskAction][]>([]);
  const [rejectTasks, setRejectTasks] = useState(true);
  const occupied = useRef(new Set<string>());
  const [entries, setEntries] = useState(() => logs(60));
  const [streamKey, setStreamKey] = useState('package-a');
  const [follow, setFollow] = useState(true);
  const [rejectFollow, setRejectFollow] = useState(true);
  const [followRequests, setFollowRequests] = useState<boolean[]>([]);
  const [size, setSize] = useState(42);
  const [narrow, setNarrow] = useState(false);
  const [actionRequests, setActionRequests] = useState(0);
  const nextLog = useRef(60);
  const taskList: TaskListProps = {
    label: '包内任务快照', tasks,
    onAction: (id, action) => {
      if (action !== 'view' && occupied.current.has(id)) return;
      setTaskRequests(values => [...values, [id, action]]);
      if (rejectTasks || action === 'view') return;
      occupied.current.add(id);
      setTasks(values => values.map(task => task.id === id ? {...task, pendingAction: action} : task));
    },
  };
  const logView: LogViewProps = {
    label: '包内日志正文', streamKey, entries, follow, discardedCount: 7,
    /* COMPACT_LOG_PROPS */
    /* LOG_TOOLBAR_PROPS */
    onFollowChange: next => {setFollowRequests(values => [...values, next]); if (!rejectFollow) setFollow(next);},
  };
  return <div data-testid="package-round9"><Stack gap={4}>
    <Text>TaskList 与 LogView：任务和日志由消费方持有，500 条输入需要消费方自行限额。</Text>
    <div style={{width: narrow ? 360 : '100%', maxWidth: '100%'}}>
      <ResizablePanels primaryLabel="包内任务分栏" secondaryLabel="包内日志分栏" primarySize={size} onSizeChange={setSize}
        primary={<TaskList {...taskList}/>} secondary={<LogView {...logView}/>}/>
    </div>
    <output aria-label="包内任务请求">{JSON.stringify(taskRequests)}</output>
    <output aria-label="包内日志跟随请求">{JSON.stringify(followRequests)}</output>
    <output aria-label="包内日志动作请求">{actionRequests}</output>
    <Checkbox label="拒绝包内任务请求" checked={rejectTasks} onCheckedChange={next => setRejectTasks(next === true)}/>
    <Checkbox label="拒绝包内日志跟随" checked={rejectFollow} onCheckedChange={next => setRejectFollow(next === true)}/>
    <Checkbox label="包内任务日志窄容器" checked={narrow} onCheckedChange={next => setNarrow(next === true)}/>
    <Button onClick={() => {
      const index = nextLog.current++;
      setEntries(values => [...values, {id: `追加-${index}`, timestamp: `追加时间 ${index}`, level: 'debug', message: `追加包内日志 ${index}`}]);
    }}>追加包内日志</Button>
    <Button onClick={() => setFollow(false)}>外部暂停包内日志</Button>
    <Button onClick={() => setFollow(true)}>外部恢复包内日志</Button>
    <Button onClick={() => setEntries([])}>清空包内日志</Button>
    <Button onClick={() => {setStreamKey(value => value === 'package-a' ? 'package-b' : 'package-a'); setEntries(logs(12, 'b'));}}>切换包内日志流</Button>
    <Button onClick={() => {
      occupied.current.clear(); setTasks(initialTasks); setTaskRequests([]); setRejectTasks(true);
      setStreamKey('package-a'); setEntries(logs(60)); setFollow(true); setRejectFollow(true); setFollowRequests([]);
      setSize(42); setNarrow(false); setActionRequests(0); nextLog.current = 60;
    }}>重置包内任务日志</Button>
  </Stack></div>;
}
