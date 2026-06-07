import React from 'react';
import ReactDOM from 'react-dom/client';
import App from './App';
import MobileApp from './mobile/MobileApp';
import './index.css';

const RootApp = window.location.pathname.startsWith('/m/') ? MobileApp : App;

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <RootApp />
  </React.StrictMode>
);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
  });
}
