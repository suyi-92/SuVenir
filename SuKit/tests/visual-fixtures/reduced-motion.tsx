import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Button, Checkbox, Progress, Skeleton, Spinner, TextField, ThemeProvider, ThemeToggle } from '@mono-ui/core';
import '@mono-ui/core/styles.css';

function MotionSample({ prefix, reduced = false }: { prefix: string; reduced?: boolean }) {
  const [checked, setChecked] = useState(false);
  const [disabled, setDisabled] = useState(false);
  const [draft, setDraft] = useState('原始草稿');
  const [calls, setCalls] = useState(0);
  return <section data-testid={prefix} className={`motion-probe${reduced ? ' ui-reduced-motion' : ''}`}>
    <Checkbox label={`${prefix}选择`} checked={checked} disabled={disabled} onCheckedChange={value => setChecked(value === true)} />
    <Button disabled={disabled} onClick={() => setCalls(value => value + 1)}>{prefix}动作</Button>
    <TextField label={`${prefix}草稿`} value={draft} disabled={disabled} onChange={event => setDraft(event.target.value)} />
    <Spinner label={`${prefix}加载中`} />
    <Progress label={`${prefix}未知进度`} value={null} />
    <Skeleton variant="text" lines={1} />
    <div className="ui-toast" data-state="open" data-testid={`${prefix}-toast-style`}>通知动画样式探针</div>
    <div className="motion-probe" data-testid={`${prefix}-descendant`}>后代与伪元素动画探针</div>
    <Button onClick={() => setDisabled(value => !value)}>{prefix}切换禁用</Button>
    <output aria-label={`${prefix}动作次数`}>{calls}</output>
  </section>;
}

function Fixture() {
  const [reduced, setReduced] = useState(true);
  return <main style={{ padding: 24, display: 'grid', gap: 16 }}>
    <style>{`
      @keyframes fixture-motion { from { opacity:.99; } to { opacity:1; } }
      .motion-probe { display:grid; gap:8px; transition:opacity .2s; animation:fixture-motion 2s; scroll-behavior:smooth; }
      .motion-probe::before,.motion-probe::after { content:""; transition:opacity .2s; animation:fixture-motion 2s; }
    `}</style>
    <ThemeToggle />
    <Button onClick={() => setReduced(value => !value)}>切换局部减少动态效果</Button>
    <MotionSample prefix="局部" reduced={reduced} />
    <MotionSample prefix="兄弟" />
  </main>;
}
createRoot(document.getElementById('root')!).render(<ThemeProvider><Fixture /></ThemeProvider>);
