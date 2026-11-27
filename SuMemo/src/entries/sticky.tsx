import React from 'react';
import ReactDOM from 'react-dom/client';
import '@sukit/workbench/styles.css';
import '../styles/sumemo.css';
import { StickyApp } from '../components/StickyApp.tsx';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <StickyApp />
  </React.StrictMode>,
);
