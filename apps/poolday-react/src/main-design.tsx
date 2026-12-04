import { StrictMode } from '@reploid/poolday-dom';
import { createRoot } from '@reploid/poolday-dom/client';
import { DesignApp } from './app/DesignApp';

const mount = document.getElementById('app');
if (!mount) throw new Error('Missing #app mount for the design page');
createRoot(mount).render(
  <StrictMode>
    <DesignApp />
  </StrictMode>,
);
