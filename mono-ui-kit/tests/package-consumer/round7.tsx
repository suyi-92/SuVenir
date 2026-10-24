import React, {useState} from 'react';
import {
  Button, Checkbox, PathField, ResizablePanels, Stack, Text, TextField,
  type PathFieldProps, type ResizablePanelsProps,
} from '@mono-ui/core';

const initialPath = 'C:\\合成资源\\已接受.txt';
const selectedPath = '\\\\合成服务器\\共享 目录\\模拟选择.txt';

// This fixture is compiled in the physically installed tgz consumer, without a source alias.
// It is kept separate so the immutable 0.3.0 consumer retains every pre-Round-7 assertion.
export function Round7Sample() {
  const [path, setPath] = useState(initialPath);
  const [rejectPath, setRejectPath] = useState(false);
  const [busy, setBusy] = useState(false);
  const [readOnly, setReadOnly] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [pathRequests, setPathRequests] = useState<string[]>([]);
  const [browseRequests, setBrowseRequests] = useState(0);
  const [result, setResult] = useState('');
  const [submits, setSubmits] = useState(0);
  const [size, setSize] = useState(50);
  const [rejectSize, setRejectSize] = useState(false);
  const [sizeRequests, setSizeRequests] = useState<number[]>([]);
  const [commits, setCommits] = useState<number[]>([]);
  const [narrow, setNarrow] = useState(false);
  const requestPath: PathFieldProps['onValueChange'] = next => {
    setPathRequests(values => [...values, next]);
    if (!rejectPath) setPath(next);
  };
  const pathField: PathFieldProps = {
    label: '包内资源路径', value: path, onValueChange: requestPath,
    onBrowse: () => {setBrowseRequests(count => count + 1); requestPath(selectedPath);},
    name: 'path', form: 'package-path-form', required: true, busy, readOnly, disabled,
    description: '模拟路径选择，不读取真实文件。保留原始字符串。',
  };
  const panels: ResizablePanelsProps = {
    primaryLabel: '包内资源设置', secondaryLabel: '包内资源预览', primarySize: size,
    onSizeChange: next => {setSizeRequests(values => [...values, next]); if (!rejectSize) setSize(next);},
    onSizeCommit: next => setCommits(values => [...values, next]),
    primary: <Stack><PathField {...pathField}/><TextField label="包内资源草稿" defaultValue="草稿保持"/></Stack>,
    secondary: <Stack><Text>合成预览，不读取真实文件。</Text><Text><output aria-label="包内预览路径">{path}</output></Text></Stack>,
  };
  const uncontrolled: ResizablePanelsProps = {
    primaryLabel: '包内非受控主栏', defaultPrimarySize: 35,
    primary: <Text>独立默认比例</Text>, secondary: <Text>持续挂载</Text>,
  };
  return <div data-testid="package-round7"><Stack gap={4}>
    <Text>当前源码未发布能力：PathField 与 ResizablePanels</Text>
    <div data-testid="package-round7-width" style={{width: narrow ? 300 : '100%', maxWidth: '100%'}}><ResizablePanels {...panels}/></div>
    <form id="package-path-form" aria-label="包内路径表单" onSubmit={event => {
      event.preventDefault(); setResult(JSON.stringify([...new FormData(event.currentTarget)])); setSubmits(count => count + 1);
    }}><Button type="submit">提交包内路径</Button></form>
    <Checkbox label="拒绝包内路径更新" checked={rejectPath} onCheckedChange={next => setRejectPath(next === true)}/>
    <Checkbox label="包内路径忙碌" checked={busy} onCheckedChange={next => setBusy(next === true)}/>
    <Checkbox label="包内路径只读" checked={readOnly} onCheckedChange={next => setReadOnly(next === true)}/>
    <Checkbox label="包内路径禁用" checked={disabled} onCheckedChange={next => setDisabled(next === true)}/>
    <Checkbox label="拒绝包内分栏更新" checked={rejectSize} onCheckedChange={next => setRejectSize(next === true)}/>
    <Checkbox label="包内窄容器" checked={narrow} onCheckedChange={next => setNarrow(next === true)}/>
    <Button onClick={() => setSize(40)}>外部重置包内比例</Button>
    <Button onClick={() => {
      setPath(initialPath); setRejectPath(false); setBusy(false); setReadOnly(false); setDisabled(false);
      setPathRequests([]); setBrowseRequests(0); setResult(''); setSubmits(0);
      setSize(50); setRejectSize(false); setSizeRequests([]); setCommits([]); setNarrow(false);
    }}>重置包内路径双栏</Button>
    <output aria-label="包内路径请求">{JSON.stringify(pathRequests)}</output>
    <output aria-label="包内选择次数">{browseRequests}</output>
    <output aria-label="包内路径表单结果">{result}</output>
    <output aria-label="包内路径提交次数">{submits}</output>
    <output aria-label="包内分栏请求">{JSON.stringify(sizeRequests)}</output>
    <output aria-label="包内分栏完成">{JSON.stringify(commits)}</output>
    <ResizablePanels {...uncontrolled}/>
  </Stack></div>;
}
