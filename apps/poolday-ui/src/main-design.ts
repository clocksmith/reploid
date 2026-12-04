import { mount } from '@reploid/poolday-dom';
import { DesignApp } from './app/DesignApp';

const container = document.getElementById('app');
if (!container) throw new Error('Missing #app mount for the design page');
mount(container, (scope) => DesignApp(scope));
