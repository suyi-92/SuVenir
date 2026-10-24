import React, {useState} from 'react';
import {
  Button, Checkbox, PathField, ResizablePanels, Stack, Text, TreeView,
  type TreeViewNode, type TreeViewProps,
} from '@mono-ui/core';

// Compiled only in the physically installed current-source archive consumer.
// Stable identity is independent of display names and literal resource paths.
const paths: Readonly<Record<string, string>> = Object.freeze({
  alpha: String.raw` \\合成服务器\共享 目录\O'Brien "资源 A".txt `,
  beta: String.raw`C:\合成资源\连续EnglishPathWithoutBreak0123456789.txt`,
});
const nodes: readonly TreeViewNode[] = Object.freeze([
  Object.freeze({id: 'workspace', label: '包内工作区', children: Object.freeze([
    Object.freeze({id: 'alpha', label: '包内资源 A'}),
    Object.freeze({id: 'group', label: '包内不可选分组', selectable: false, children: Object.freeze([
      Object.freeze({id: 'beta', label: '包内资源 B'}),
    ])}),
    Object.freeze({id: 'empty', label: '包内空 children 叶节点', children: Object.freeze([])}),
  ])}),
  Object.freeze({id: 'locked', label: '包内禁用分支', disabled: true, children: Object.freeze([
    Object.freeze({id: 'locked-child', label: '包内继承禁用后代'}),
  ])}),
  Object.freeze({id: 'same-a', label: '包内同名资源'}),
  Object.freeze({id: 'same-b', label: '包内同名资源'}),
]);

export function Round8Sample() {
  const [expanded, setExpanded] = useState<readonly string[]>(['locked']);
  const [selected, setSelected] = useState<string | null>(null);
  const [rejectExpand, setRejectExpand] = useState(false);
  const [rejectSelect, setRejectSelect] = useState(false);
  const [expandRequests, setExpandRequests] = useState<readonly string[][]>([]);
  const [selectRequests, setSelectRequests] = useState<(string | null)[]>([]);
  const [size, setSize] = useState(48);
  const [narrow, setNarrow] = useState(false);
  const tree: TreeViewProps = {
    label: '包内合成资源树', nodes, expandedIds: expanded, selectedId: selected,
    onExpandedChange: next => {
      setExpandRequests(values => [...values, [...next]]);
      if (!rejectExpand) setExpanded(next);
    },
    onSelectedChange: next => {
      setSelectRequests(values => [...values, next]);
      if (!rejectSelect) setSelected(next);
    },
    emptyMessage: '包内暂无资源',
  };
  const path = selected === null ? undefined : paths[selected];
  return <div data-testid="package-round8"><Stack gap={4}>
    <Text>当前源码未发布能力：TreeView，组合既有路径字段和双栏。</Text>
    <Button>包内树前入口</Button>
    <div style={{width: narrow ? 320 : '100%', maxWidth: '100%'}}>
      <ResizablePanels primaryLabel="包内树主栏" secondaryLabel="包内树预览" primarySize={size} onSizeChange={setSize}
        primary={<TreeView {...tree}/>}
        secondary={<Stack><Text><output aria-label="包内树预览选择">{selected ?? '未选择'}</output></Text>
          {path === undefined ? <Text>包内当前资源没有路径</Text>
            : <PathField label="包内树只读路径" value={path} onValueChange={() => {}} onBrowse={() => {}} readOnly/>}
        </Stack>}/>
    </div>
    <Button>包内树后入口</Button>
    <Checkbox label="拒绝包内树展开" checked={rejectExpand} onCheckedChange={next => setRejectExpand(next === true)}/>
    <Checkbox label="拒绝包内树选择" checked={rejectSelect} onCheckedChange={next => setRejectSelect(next === true)}/>
    <Checkbox label="包内树窄容器" checked={narrow} onCheckedChange={next => setNarrow(next === true)}/>
    <Button onClick={() => {setSelected('beta'); setExpanded(['workspace', 'group', 'locked']);}}>外部选择包内树 B</Button>
    <Button onClick={() => setExpanded(['locked'])}>外部收起包内树</Button>
    <Button onClick={() => {
      setExpanded(['locked']); setSelected(null); setRejectExpand(false); setRejectSelect(false);
      setExpandRequests([]); setSelectRequests([]); setSize(48); setNarrow(false);
    }}>重置包内树</Button>
    <output aria-label="包内树展开请求">{JSON.stringify(expandRequests)}</output>
    <output aria-label="包内树选择请求">{JSON.stringify(selectRequests)}</output>
  </Stack></div>;
}
