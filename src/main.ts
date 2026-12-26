import './app.css';
import { mount } from 'svelte';
import App from './App.svelte';

mount(App, { target: document.getElementById('app')! });

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  // Only offline use depends on this, so a failure is not worth a message.
  navigator.serviceWorker.register('./sw.js').catch(() => {});
}
