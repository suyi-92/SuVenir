import React from 'react';
import ReactDOM from 'react-dom/client';
import '@sukit/workbench/styles.css';
import '@sudex/ui/styles.css';
import './app.css';
import { App } from './App.tsx';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
