import React,{StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import {Page,ThemeProvider} from '@sukit/core';
import {SelectLongValueSample} from '../package-consumer/select-long-value';
import '@sukit/core/styles.css';
createRoot(document.getElementById('root')!).render(<StrictMode><ThemeProvider><Page><SelectLongValueSample/></Page></ThemeProvider></StrictMode>);
