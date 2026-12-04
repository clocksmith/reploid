import { mount } from '@reploid/poolday-dom';
import { DocsApp } from './app/DocsApp';

const container = document.getElementById('app');
if (!container) throw new Error('Missing #app mount for the docs page');
mount(container, (scope) => DocsApp(scope));
