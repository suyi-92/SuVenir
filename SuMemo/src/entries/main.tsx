import React from 'react';
import ReactDOM from 'react-dom/client';
import '@sukit/workbench/styles.css';
import '../styles/sumemo.css';
import { MainApp } from '../components/MainApp.tsx';

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <MainApp />
  </React.StrictMode>,
);
