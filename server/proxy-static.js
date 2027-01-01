import { decode } from '../scripts/documents.mjs';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { serveBrowserTree } from './browser-tree.js';

const PRODUCT_ROUTES = ['/', '/work', '/network', '/models', '/models/:modelId', '/improve', '/examples', '/experiments', '/operator', '/ask', '/compute', '/records', '/history'];
const CHANGE_PASSPORT_ROUTES = ['/passports'];
const SUBSTRATE_ROUTES = ['/zero', '/x'];
const PAGE_ROUTES = [
  ['/design', 'design.html'],
  [['/docs', '/docs/'], 'docs.html'],
  [['/browse', '/browse/'], 'browse.html'],
  ['/x/design', 'x/design.html'],
  [['/audit', '/audit/'], 'audit.html'],
  ['/reset', 'reset.html'],
];

const setWgslHeaders = (res, filePath) => {
  if (filePath.endsWith('.wgsl')) {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  }
};

/** Mount the composed browser namespace without depending on the entrypoint's directory. */
export function mountProxyStaticRoutes(app, { serverDirectory: __dirname, browserFile, decoFeedback, decoFeedbackOptions, dopplerDemoDir, dopplerKernelDir, dopplerRootDir, protoRootDir, staticRootDir }) {
app.use((req, res, next) => {
  // Set correct MIME type for WebGPU shader files
  if (req.path.endsWith('.wgsl')) {
    res.type('text/plain; charset=utf-8');
  }
  next();
});

const sendUiFile = async (res, filePath) => {
  if (!decoFeedback || !decoFeedbackOptions) {
    res.sendFile(filePath);
    return;
  }
  const html = await fs.promises.readFile(filePath, 'utf8');
  res.type('html').send(decoFeedback.injectFeedbackBridgeHtml(html, decoFeedbackOptions));
};

// Main routes
app.get(PRODUCT_ROUTES, (req, res, next) => {
  res.setHeader('X-Reploid-Experience', 'browser-inference-pool');
  sendUiFile(res, browserFile('pool-entry.html')).catch(next);
});

app.get(CHANGE_PASSPORT_ROUTES, (req, res, next) => {
  res.setHeader('X-Reploid-Experience', 'change-passport');
  sendUiFile(res, browserFile('change-passport-entry.html')).catch(next);
});

app.get(SUBSTRATE_ROUTES, (req, res, next) => {
  const surface = req.path.replace(/\/+$/, '') === '/zero' ? 'zero' : 'x';
  res.setHeader('X-Reploid-Experience', surface);
  sendUiFile(res, browserFile(`${surface}.html`)).catch(next);
});

app.get(['/doppler', '/doppler/'], (req, res) => {
  res.sendFile(path.join(dopplerDemoDir, 'index.html'));
});

app.get(['/design/poolday', '/design/poolday/'], (req, res) => res.redirect(301, '/design'));
for (const [route, file] of PAGE_ROUTES) {
  app.get(route, (req, res) => {
    res.sendFile(browserFile(file));
  });
}

app.get('/SECURITY_AUDIT.md', (req, res) => {
  res.type('text/markdown; charset=utf-8');
  res.send(decode(fs.readFileSync(path.join(__dirname, '..', 'docs', 'SECURITY_AUDIT.doc.jsonl'), 'utf8')));
});

// Serve DOPPLER and runtime static trees
app.use('/doppler', express.static(dopplerRootDir, { setHeaders: setWgslHeaders }));
app.use('/proto', express.static(protoRootDir, { setHeaders: setWgslHeaders }));
app.use('/gpu/kernels', express.static(dopplerKernelDir, {
  setHeaders: (res) => {
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  }
}));

app.use(staticRootDir
  ? express.static(staticRootDir, { setHeaders: setWgslHeaders })
  : serveBrowserTree({ setHeaders: setWgslHeaders }));

// 404 handler
app.use((req, res) => {
  res.status(404).send('File not found');
});
}
