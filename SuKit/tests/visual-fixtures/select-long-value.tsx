import React,{StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Page,ThemeProvider} from '@mono-ui/core';
import {SelectLongValueSample} from '../package-consumer/select-long-value';
import '@mono-ui/core/styles.css';
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><Page><SelectLongValueSample/></Page></ThemeProvider></StrictMode>);
