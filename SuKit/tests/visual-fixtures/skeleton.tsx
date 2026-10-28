import React,{StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Button,Page,Panel,Skeleton,Stack,ThemeProvider,type SkeletonProps} from '@mono-ui/core';
import '@mono-ui/core/styles.css';

const samples:readonly {id:string;props:SkeletonProps}[]=[
 {id:'defaults',props:{}},{id:'lower',props:{lines:0}},{id:'upper',props:{lines:99}},
 {id:'fraction',props:{lines:2.9}},{id:'nan',props:{lines:NaN}},{id:'infinity',props:{lines:Infinity}},
 {id:'list',props:{variant:'list',lines:2.8}},{id:'block',props:{variant:'block',lines:6}},
 ...(['sm','md','lg'] as const).map(size=>({id:size,props:{variant:'list' as const,size,lines:1}})),
];
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><Page><Stack gap={4}>
 <Button>占位前的按钮</Button>
 {samples.map(sample=><Panel key={sample.id} title={sample.id}><div data-skeleton-case={sample.id}><Skeleton {...sample.props}/></div></Panel>)}
 <Button>占位后的按钮</Button>
</Stack></Page></ThemeProvider></StrictMode>);
