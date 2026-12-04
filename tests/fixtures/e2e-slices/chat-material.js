import { test, expect } from "@playwright/test";
import { navigateWorkspace, workspaceControl } from "../workspace-navigation.js";
import { openParticipantControls } from "../signaling-interruption.js";
import { participantLabel } from "../../../apps/poolday/ui/pool-home/computer-labels.js";

export function register() {
  test.describe("chat-material", () => {


// Explicit host-state fixtures exercise presentation, not model inference.
async function installConversation(page, theme, { network = true } = {}) {
  await page.evaluate(async ({ theme, network }) => {
    const { createExecutionPolicy } = await import('/vendor/reploid/chat/execution-policy.js');
    const privacy = network ? createExecutionPolicy({ placement: 'network-allowed', recipients: { kind: 'open', ids: [] } }) : createExecutionPolicy();
    const { mountPoolday } = await import('/ui/react/app.js');
    localStorage.setItem('reploid.appearance.v1', theme);
    const model = { id: 'fixture-model', name: 'Presentation model', identity: 'sha256:' + 'a'.repeat(64), availability: 'ready', contextLength: 4096 };
    let state;
    const listeners = new Set();
    const drafts = new Map();
    const session = {
      getState: () => state,
      select(id) { state.selectedId = id; state.activeThread = state.threads.find(thread => thread.id === id) || null; listeners.forEach(callback => callback(state)); },
      subscribe(callback) { listeners.add(callback); callback(state); return () => listeners.delete(callback); },
      cancel() { window.setVisualState('cancelled'); },
      // Commands the fixture accepts without effect: it replays host state, it never executes.
      setExecutionPrivacy() {}, setExecutionLocation() {}, connect: async () => {}, close: async () => {},
      getDraft: id => drafts.get(id),
      saveDraft: (id, draft) => drafts.set(id, draft),
      getDocumentSources: content => content === 'Document question' ? {
        question: 'What does the supplied document say?',
        documents: [{ name: 'Notes.md', passages: [{ id: 'D1:P1', text: 'Keep the original amount of 42 dollars.' }] }]
      } : null
    };
    window.setVisualMessages = (question, answer) => {
      state.activeThread.messages[0].content = question;
      state.activeThread.messages[1].content = answer;
      listeners.forEach(callback => callback(state));
    };
    window.setVisualAcquisition = acquisition => { state.acquisition = acquisition; listeners.forEach(callback => callback(state)); };
    window.setVisualSupply = count => {
      state.models = Array.from({ length: count }, (_, i) => {
        const id = 'ready-' + i, peerId = 'supply-peer-' + i;
        return { ...model, id, name: 'Ready model ' + i, identity: 'sha256:' + i.toString(16).padStart(64, '0'),
          availability: 'ready', networkAvailability: 'ready', providerIds: [peerId], reachableProviderIds: [peerId] };
      });
      state.defaultModel = state.models[0] || model;
      state.discoveryPhase = 'observed';
      const peers = state.models.map(row => ({ peerId: row.providerIds[0], model: row.id, readiness: 'ready' }));
      state.network = { consumer: { connectionState: 'connected', peers },
        connections: peers.map(({ peerId: id }) => ({ id, phase: 'connected' })) };
      listeners.forEach(callback => callback(state));
    };
    window.setVisualSources = ({ local = false, shared = true, peers = [] } = {}) => {
      let availability = 'unavailable';
      if (local) availability = 'cached';
      else if (shared) availability = 'ready';
      const base = { ...model, name: 'Qwen 3.5 0.8B', localCached: local,
        providerIds: peers.filter(peer => peer.model === model.id).map(peer => peer.peerId),
        availability, networkAvailability: shared ? 'ready' : 'unavailable' };
      state.models = [base]; state.defaultModel = base; state.peerDiscoveryTimedOut = true; state.discoveryPhase = 'observed';
      state.network = { consumer: { connectionState: 'connected', peers },
        connections: peers.map(peer => ({ id: peer.peerId, phase: 'connected' })) };
      listeners.forEach(callback => callback(state));
    };
    // The owner's "Answer on" report: one stored model, one shared model, one download and three unavailable ones.
    // `phase` replays discovery: searching, then the shared model busy, then ready on one or two computers.
    window.setVisualCatalog = ({ phase = 'ready', providers = 1, desktop = false } = {}) => {
      let shared = 'ready';
      if (phase === 'searching') shared = 'unavailable';
      else if (phase === 'busy') shared = 'busy';
      const peerIds = phase === 'searching' ? [] : Array.from({ length: providers }, (_, i) => 'peer-' + i);
      const entry = (id, name, extra) => ({ ...model, id, name, identity: 'sha256:' + id.padEnd(64, '0').slice(0, 64),
        availability: 'unavailable', networkAvailability: 'unavailable', providerIds: [], ...extra });
      state.models = [
        entry('qwen-0-8b', 'Qwen 3.5 0.8B', { localCached: true, availability: 'cached' }),
        entry('qwen-35b', 'Qwen 3.6 35B A3B', { availability: shared, networkAvailability: shared, providerIds: peerIds, reachableProviderIds: peerIds }),
        entry('qwen-2b', 'Qwen 3.5 2B', { source: { baseUrl: 'https://models.example/qwen-2b/' } }),
        entry('qwen-0-8b-ner', 'Qwen 3.5 0.8B NER JSON LoRA', {}),
        entry('qwen-27b', 'Qwen 3.8 27B', {}),
        entry('qwen-flash', 'Qwen 3.8 Flash-Next', {})
      ];
      state.defaultModel = state.models[1];
      state.discoveryPhase = phase === 'searching' ? 'searching' : 'observed';
      state.ownerPairing = desktop ? { status: 'online', hostParticipantId: 'peer:desktop', hostLabel: 'Studio' } : null;
      state.network = { consumer: { connectionState: 'connected', peers: peerIds.map(peerId => ({ peerId, model: 'qwen-35b', readiness: 'ready' })) },
        connections: peerIds.map(id => ({ id, phase: 'connected' })) };
      listeners.forEach(callback => callback(state));
    };
    window.setVisualTiming = timing => {
      state.activeThread.attempts[0].execution.timing = timing;
      listeners.forEach(callback => callback(state));
    };
    window.addLaterAnswer = () => {
      const earlier = state.activeThread.attempts[0];
      state.activeThread.attempts.push({ ...structuredClone(earlier), id: 'later', execution: { ...earlier.execution, completion: { promptTokenCount: 123, generatedTokenCount: 45 } } });
      state.activeThread.messages.push({ id: 'later-answer', role: 'assistant', attemptId: 'later', content: 'A later answer' });
      listeners.forEach(callback => callback(state));
    };
    window.setVisualMetrics = metrics => {
      state.activeThread.attempts[0].execution.stepSummary = { metrics };
      listeners.forEach(callback => callback(state));
    };
    window.setVisualThreads = (count = 6) => {
      const template = state.activeThread;
      const purposes = ['Compare weekend plans', 'Review the formatter', 'Notes for the next meeting', 'Summarize the reading', 'Check the itinerary', 'Follow up on the proposal'];
      state.threads = Array.from({ length: count }, (_, index) => ({
        ...structuredClone(template), id: 'recent-' + index, purpose: purposes[index % purposes.length], createdAt: 10 - index,
        messages: template.messages.map(message => ({ ...message, ...(message.attemptId ? { attemptId: 'attempt-' + index } : {}) })),
        attempts: template.attempts.map(attempt => ({ ...attempt, id: 'attempt-' + index, status: index === 0 ? attempt.status : 'completed' }))
      }));
      state.selectedId = state.threads[0].id; state.activeThread = state.threads[0];
      state.runningIds = state.activeThread.attempts[0].status === 'executing' ? [state.selectedId] : [];
      listeners.forEach(callback => callback(state));
    };
    window.setVisualState = mode => {
      const busy = ['queued', 'loading', 'executing', 'approval', 'cancelling'].includes(mode);
      const empty = ['empty', 'unavailable', 'preparing'].includes(mode);
      const thread = { id: 'thread', purpose: 'Review the formatter', model,
        permissions: { sharingScope: 'mesh' }, privacy, grants: [],
        messages: [{ id: 'question', role: 'user', content: 'Check the formatter against malformed JSON.' },
          { id: 'response', role: 'assistant', attemptId: 'attempt', content: mode === 'completed' ? 'Valid values are preserved. Two malformed inputs need a clearer error.' : 'Checking edge cases…' }],
        attempts: [{ id: 'attempt', status: mode, execution: { placement: 'two-device-layer-partition', participantA: 'fixture-A', participantB: 'fixture-B', requesterId: 'requester', splitLayer: 12, ...(mode === 'completed' ? { completion: { promptTokenCount: 768, generatedTokenCount: 256 } } : {}) },
          approval: mode === 'approval' ? { id: 'approval', peerId: 'fixture-peer', modelId: model.id,
            input: 'Check these public JSON edge cases.', options: {}, limits: { maxOutputTokens: 1024 } } : null }] };
      let availability = 'ready';
      if (mode === 'preparing') availability = 'preparing';
      else if (empty) availability = 'unavailable';
      state = { models: [{ ...model, availability }], defaultModel: model,
        threads: empty ? [] : [thread], selectedId: empty ? null : thread.id,
        activeThread: empty ? null : thread, runningIds: busy ? [thread.id] : [], discoveryPhase: 'observed',
        network: { consumer: { peers: [] } } };
      listeners.forEach(callback => callback(state));
    };
    window.setVisualState('empty');
    const root = document.createElement('div');
    document.body.replaceChildren(root);
    window.disposeVisual = mountPoolday(root, { host: { chat: session, close: async () => {} }, viewState: { privacy } });
  }, { theme, network });
  await expect(page.locator('[data-composer-input]')).toBeVisible();
}

const animation = (locator, pseudo = '::after') => locator.evaluate((node, pseudo) => getComputedStyle(node, pseudo).animationName, pseudo);

test('phone chat gives the composer the bottom edge and keeps one header above it', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'light');
  await page.evaluate(() => { window.setVisualState('completed'); window.setVisualThreads(20); });
  for (const height of [844, 460]) {
    await page.setViewportSize({ width: 390, height });
    await expect.poll(async () => { const box = await page.locator('[data-composer-area]').boundingBox(); return height - (box.y + box.height); }).toBeLessThanOrEqual(16);
    const header = await page.locator('[data-thread-sidebar]').boundingBox();
    expect(header.y + header.height).toBeLessThanOrEqual((await page.locator('[data-conversation-area]').boundingBox()).y + 1);
    expect((await page.locator('[data-conversation-area]').boundingBox()).width).toBeGreaterThan(350);
    await navigateWorkspace(page, 'threads');
    const threads = page.locator('[data-threads-dialog] .pool-drawer-body');
    expect(await threads.evaluate(e => e.scrollHeight > e.clientHeight)).toBe(true);
    await page.locator('[data-thread-item-id]').nth(1).click();
    await expect(page.locator('[data-thread-panel]')).toBeHidden();
  }
  await page.screenshot({ path: info.outputPath('phone-chat.png') });
});

test('compact chat keeps attempt status reachable and composer visible', async ({ page, baseURL }, info) => {
  const origin = new URL(baseURL).origin;
  await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
  await page.routeWebSocket('**/*', socket => {
    const url = new URL(socket.url()); url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:';
    if (url.origin === origin) socket.connectToServer(); else socket.close();
  });
  await page.setViewportSize({ width: 320, height: 460 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'light');
  for (const [mode, label] of [['empty', 'No model ready'], ['queued', 'Queued'],
    ['executing', 'Executing'], ['cancelling', 'Stopping'], ['cancelled', 'Stopped']]) {
    await page.evaluate(mode => window.setVisualState(mode), mode);
    const status = page.locator('[data-execution-activity]:not([hidden]) [data-execution-trigger]');
    if (mode !== 'empty') {
      // The answer's status is its activity control's name; a finished answer's control names its receipt.
      await expect(status).toHaveAttribute('aria-label', new RegExp(`^${mode === 'executing' ? 'Generating' : label}`));
      await expect(status).toBeVisible();
      await status.scrollIntoViewIfNeeded();
      await expect(status).toBeInViewport();
    }
    if (mode === 'empty') {
      await expect(page.locator('[data-composer-status-row], [data-prompt-disclosure]')).toHaveCount(0);
      await expect(page.locator('[data-message-stream]')).toBeEmpty();
      await expect(page.locator('[data-composer-input]')).toHaveAttribute('placeholder', /^Message/);
    }
    await expect(page.locator('[data-composer-input]')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    // Attempt status lives in the answer's footer on this route; there is no app bar ribbon to overflow.
    await expect(page.locator('[data-execution-ribbon]')).toHaveCount(0);
    if (mode === 'cancelling') await page.screenshot({ path: info.outputPath('compact-stopping.png'), fullPage: true });
  }
});

for (const theme of ['light', 'dark']) for (const width of [1440, 390, 320]) {
  test(`${theme} conversation materials at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: width === 1440 ? 1000 : 844 });
    await page.goto('/');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await installConversation(page, theme);
    const field = page.locator('[data-composer-field]');
    for (const state of ['empty', 'unavailable', 'preparing', 'queued', 'loading', 'executing', 'interrupted', 'completed']) {
      await page.evaluate(state => window.setVisualState(state), state);
      await expect(field).toHaveAttribute('data-activity', 'idle');
      expect(await animation(field)).toBe('none');
      const geometry = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth - innerWidth,
        bar: document.querySelector('[data-chat-rail-toolbar]').getBoundingClientRect().toJSON(),
        content: document.querySelector('[data-chat-workspace]').getBoundingClientRect().toJSON(),
        composer: document.querySelector('[data-composer-area]').getBoundingClientRect().toJSON(), height: innerHeight, width: innerWidth
      }));
      expect(geometry.overflow).toBeLessThanOrEqual(1);
      expect(geometry.composer.bottom).toBeLessThanOrEqual(geometry.height);
      const guidance = page.locator('[data-model-status]');
      if (width < 760 && await guidance.isVisible()) {
        const hint = await guidance.boundingBox();
        expect(hint.width).toBeGreaterThan(0);
        expect(hint.x).toBeGreaterThanOrEqual(geometry.composer.x);
        expect(hint.x + hint.width).toBeLessThanOrEqual(geometry.composer.right);
      }
      // One bar spans the workspace: it sits inside the page gutters and the composer column sits inside it.
      expect(geometry.bar.left).toBeGreaterThanOrEqual(8);
      expect(geometry.bar.right).toBeLessThanOrEqual(geometry.width - 8);
      expect(geometry.composer.x).toBeGreaterThanOrEqual(geometry.bar.left - 1);
      expect(geometry.composer.right).toBeLessThanOrEqual(geometry.bar.right + 1);
      if (state === 'executing') {
        await expect(page.locator('[data-composer-stop]')).toBeVisible();
      }
      if (['empty', 'unavailable', 'preparing', 'executing', 'interrupted', 'completed'].includes(state)) {
        await page.screenshot({ path: testInfo.outputPath(`${theme}-${width}-${state}.png`), fullPage: true });
      }
    }
    // Prove composable material actually wins the cascade, including the focus modifier.
    const textarea = page.locator('[data-composer-input]');
    await textarea.focus();
    const focused = await field.evaluate(node => {
      const css = getComputedStyle(node);
      return { background: css.backgroundImage, outline: css.outlineStyle, height: node.getBoundingClientRect().height };
    });
    expect(focused.background).toContain('linear-gradient');
    expect(focused.outline).toBe('solid');
    expect(focused.height).toBeGreaterThanOrEqual(44);
    // Focus has a stronger edge; the unfocused glass keeps one fill through hovers and drawer changes.
    await textarea.blur();
    const glassFill = await field.evaluate(node => getComputedStyle(node).backgroundImage);
    expect(glassFill).toContain('linear-gradient');
    await page.locator('[data-open-model]').click();
    await page.locator('[data-model-picker] [data-next-model] .pool-option').first().hover();
    await page.locator('[data-model-picker-close]').click();
    await navigateWorkspace(page, 'threads');
    expect(await field.evaluate(node => getComputedStyle(node).backgroundImage)).toBe(glassFill);
    await page.locator('[data-close-threads]').click();
    await openParticipantControls(page);
    await expect(page.locator('[data-contextual-inspector]:visible')).toBeVisible();
    await expect(page.locator('[data-inspector-pane="participants"]')).toBeVisible();
    await expect(page.locator('[data-mesh-connect]')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
    for (const control of await page.locator('.pool-button:visible').all()) {
      expect((await control.boundingBox()).height).toBeGreaterThanOrEqual(44);
    }
  });
}

test('activity settles, stops on cancel and respects accessibility settings', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'light');
  // One animation belongs to the active answer; model choice and composer stay still.
  const model = page.locator('[data-open-model]'), field = page.locator('[data-composer-field]');
  await page.evaluate(() => window.setVisualState('completed'));
  expect(await animation(model)).toBe('none');
  await page.evaluate(() => window.setVisualState('executing'));
  const status = page.locator('[data-message-role=assistant] [data-tool-status]');
  expect(await animation(status, '::before')).toBe('pool-dot-pulse');
  await page.locator('[data-composer-stop]').click();
  expect(await animation(field)).toBe('none');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => window.setVisualState('executing'));
  expect(await animation(field)).toBe('none');
  expect(await animation(model)).toBe('none');
  expect(await animation(status, '::before')).toBe('none');
  await page.emulateMedia({ forcedColors: 'active' });
  expect(await field.evaluate(node => getComputedStyle(node, '::after').display)).toBe('none');
  // Disposing the workspace leaves nothing running behind it.
  await page.evaluate(() => window.disposeVisual());
  await expect(field).toHaveCount(0);
});

test('reading and phone controls retain long answers, code, sources and a saved draft', async ({ page }, info) => {
  await page.setViewportSize({ width: 1440, height: 1000 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  await page.evaluate(() => {
    window.setVisualState('completed');
    window.setVisualMessages('Document question', '## Reviewed answer\n\nThe amount remains 42 dollars. [D1:P1]\n\n'
      + '```js\nconst amount = 42;\n```\n\n' + Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: Preserve the supplied conditions and explain each change clearly.\n\n`).join(''));
  });
  const stream = page.locator('[data-message-stream]');
  await page.locator('[data-chat-transcript]').evaluate(node => { node.scrollTop = 0; });
  await page.locator('[data-composer-input]').fill('Keep this draft while I read.');
  await expect(page.locator('[data-copy-code]')).toHaveText('Copy code');
  await page.locator('[data-source-reference]').click();
  await expect(page.locator('#source-question-D1-P1')).toBeFocused();
  await expect(page.locator('[data-message-role=user] details')).toHaveAttribute('open', '');
  await expect(page.locator('[data-composer-input]')).toHaveValue('Keep this draft while I read.');
  expect((await stream.boundingBox()).width).toBeLessThanOrEqual(768);
  await page.screenshot({ path: info.outputPath('desktop-reading.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 460 });
  await expect(page.locator('[data-composer-input]')).toBeInViewport();
  await expect(page.locator('[data-thread-sidebar]')).toBeVisible();
  await expect(page.locator('[data-thread-list] [data-thread-item-id]').first()).toBeHidden();
  // Threads opens as a full-width sheet on phones; conversation export lives in Conversation details.
  await navigateWorkspace(page, 'threads');
  await expect(page.locator('[data-threads-dialog]')).toBeVisible();
  await expect(page.locator('[data-composer-input]')).toHaveValue('Keep this draft while I read.');
  await expect(page.locator('[data-show-archived]')).toBeVisible();
  await page.locator('[data-close-threads]').click();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeFocused();
  await page.locator('[data-inspector-section="conversation"]').click();
  await expect(page.locator('[data-conversation-download]')).toBeVisible();
  await page.locator('[data-conversation-download]').scrollIntoViewIfNeeded();
  await expect(page.locator('[data-conversation-download]')).toBeInViewport();
  await page.locator('[data-close-inspector]:visible').click();
  await expect(page.locator('[data-inspector-section="conversation"]')).toBeFocused();
  await expect(page.locator('[data-composer-input]')).toHaveValue('Keep this draft while I read.');
  await page.screenshot({ path: info.outputPath('phone-reading-keyboard.png'), fullPage: true });
});


test('bounded inspector and reduced viewport preserve a long conversation and composer', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'dark');
  await page.evaluate(() => window.setVisualState('executing'));
  await page.evaluate(() => {
    const stream = document.querySelector('[data-message-stream]');
    for (let i = 0; i < 100; i++) { const p = document.createElement('p'); p.textContent = `Earlier message ${i}`; stream.append(p); }
    document.querySelector('[data-chat-transcript]').scrollTop = 100;
  });
  const before = await page.locator('[data-composer-area]').boundingBox();
  for (let i = 0; i < 3; i++) {
    // Conversation details opens from its stable toolbar destination and restores focus on Escape.
    await page.locator('[data-inspector-section="conversation"]').click();
    await expect(page.locator('[data-inspector-route]')).toContainText('Split across 2 computers');
    await page.keyboard.press('Escape'); await expect(page.locator('[data-inspector-section="conversation"]')).toBeFocused();
  }
  expect(await page.locator('[data-composer-area]').boundingBox()).toEqual(before);
  expect(await page.locator('[data-chat-transcript]').evaluate(node => node.scrollTop)).toBe(100);
  await page.setViewportSize({ width: 390, height: 460 });
  await page.locator('[data-composer-input]').focus();
  const composer = await page.locator('[data-composer-area]').boundingBox();
  expect(composer.y + composer.height).toBeLessThanOrEqual(460);
  expect((await page.locator('[data-chat-transcript]').boundingBox()).height).toBeGreaterThanOrEqual(60);
  await expect.poll(() => page.locator('[data-composer-stop]').evaluateAll(nodes => nodes.some(node => {
    const box = node.getBoundingClientRect(); return box.width > 0 && box.top >= 0 && box.bottom <= innerHeight;
  }))).toBe(true);
  await page.screenshot({ path: info.outputPath('reduced-viewport.png'), fullPage: true });
});

test('keyboard-sized visual viewport compacts the workspace without resizing the layout viewport', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  await page.evaluate(() => window.setVisualState('executing'));
  await page.locator('[data-composer-input]').fill('Keep this draft');
  // Explicit viewport fixture: models keyboards that leave CSS height queries unchanged.
  await page.evaluate(() => {
    Object.defineProperty(visualViewport, 'height', { configurable: true, value: 460 });
    visualViewport.dispatchEvent(new Event('resize'));
  });
  expect(await page.evaluate(() => innerHeight)).toBe(844);
  const composer = await page.locator('[data-composer-area]').boundingBox();
  expect(composer.y + composer.height).toBeLessThanOrEqual(460);
  expect((await page.locator('[data-chat-transcript]').boundingBox()).height).toBeGreaterThanOrEqual(60);
  await expect(page.locator('[data-composer-input]')).toHaveValue('Keep this draft');
  await page.screenshot({ path: info.outputPath('visual-viewport-keyboard.png'), fullPage: true });
  await page.evaluate(() => {
    delete visualViewport.height; visualViewport.dispatchEvent(new Event('resize'));
  });
  expect((await page.locator('[data-composer-area]').boundingBox()).y).toBeGreaterThan(460);
  await expect(page.locator('[data-composer-input]')).toHaveValue('Keep this draft');
});

test('Verification Worker accepts the conversation presentation module', async ({ page }, info) => {
  await page.goto('/');
  const verification = await page.evaluate(async () => {
    // The host decisions the React product renders, beside the chat session they read. (The React entry is a built
    // bundle with the framework inside; the sandbox checks the source modules a change can patch.)
    const paths = ['/host/decisions/conversation-controller.js', '/host/decisions/transcript.js', '/host/decisions/model-choices.js',
      '/ui/pool-home/execution-activity.js', '/ui/components/model-select.js', '/host/chat-session.js'];
    const snapshot = Object.fromEntries(await Promise.all(paths.map(async path => {
      const response = await fetch(path);
      if (!response.ok) throw new Error(`Missing presentation module: ${path} ${response.status}`);
      return [path, await response.text()];
    })));
    return new Promise((resolve, reject) => {
      const worker = new Worker('/core/verification-worker.js');
      const timer = setTimeout(() => { worker.terminate(); reject(new Error('Verification Worker timeout')); }, 10000);
      worker.onmessage = event => { clearTimeout(timer); worker.terminate(); resolve(event.data); };
      worker.onerror = event => { clearTimeout(timer); worker.terminate(); reject(new Error(event.message)); };
      worker.postMessage({ type: 'VERIFY', snapshot });
    });
  });
  expect(verification.passed, JSON.stringify(verification)).toBe(true);
  await info.attach('presentation-verification', { body: JSON.stringify(verification, null, 2), contentType: 'application/json' });
});


test('answer activity shows observed shares and preserves its disclosure during updates', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'dark');
  await page.evaluate(() => window.setVisualState('executing'));
  const activity = page.locator('[data-inspected-activity]');
  await expect(activity).not.toBeVisible();
  const trigger = page.locator('[data-execution-trigger]:visible');
  await trigger.focus();
  await page.keyboard.press('Enter');
  await expect(activity.getByRole('img')).toHaveCount(0);
  await page.evaluate(() => window.setVisualMetrics({ localStepMs: { count: 4, total: 1000 }, remoteStepMs: { count: 4, total: 3000 } }));
  await expect(activity).toBeVisible();
  await expect(activity.getByRole('img')).toHaveAttribute('aria-label', `Recorded step time share: ${participantLabel('fixture-A')} 25%, ${participantLabel('fixture-B')} 75%`);
  await expect(activity).toContainText('25% · 4.0 steps/s');
  await expect(activity).toContainText('75% · 1.3 steps/s');
  await expect.poll(() => page.locator('[data-drawer-moving]').count()).toBe(0);
  const panel = await activity.boundingBox();
  expect(panel.width).toBeLessThanOrEqual(350);
  expect(panel.x + panel.width).toBeLessThanOrEqual(390);
  await page.screenshot({ path: info.outputPath('activity.png'), fullPage: true });
  await page.keyboard.press('Escape');
  await expect(activity).not.toBeVisible();
});

for (const theme of ['light', 'dark']) for (const width of [1440, 390]) {
  test(`recent thread rail and live digests ${theme} ${width}`, async ({ page, baseURL }, info) => {
    const origin = new URL(baseURL).origin;
    await page.route('**/*', route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort());
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await installConversation(page, theme);
    const threads = page.locator('[data-thread-item-id]:visible');
    for (const mode of ['empty', 'executing', 'interrupted', 'completed']) {
      await page.evaluate(mode => { window.setVisualState(mode); if (mode !== 'empty') window.setVisualThreads(); }, mode);
      // Threads live in a drawer; before it opens they exist but are not visible.
      await expect(page.locator('[data-thread-item-id]')).toHaveCount(mode === 'empty' ? 0 : 6);
      const rail = await page.locator('[data-thread-sidebar]').boundingBox();
      const settings = await page.locator('[data-inspector-section="settings"]').boundingBox();
      expect(rail.y + rail.height - settings.y - settings.height).toBeLessThanOrEqual(12);
      await page.screenshot({ path: info.outputPath(`rail-${mode}-collapsed.png`) });
      await navigateWorkspace(page, 'threads');
      await expect(threads).toHaveCount(mode === 'empty' ? 0 : 6);
      // The context ring left the vanilla page before this port (no [data-context-percent] is rendered there either).
      await expect(page.locator('[data-composer-area] [data-execution-location]')).toHaveCount(0);
      await expect(page.locator('[data-contextual-inspector]:visible')).toHaveCount(0);
      const expanded = await page.locator('[data-threads-dialog]').boundingBox();
      const create = await page.locator('[data-new-thread]').boundingBox();
      expect(create.x + create.width).toBeLessThanOrEqual(expanded.x + expanded.width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
      if (mode === 'executing') {
        await expect(page.locator('[data-thread-item-id="recent-0"]')).toHaveAttribute('data-activity', 'executing');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        expect(await animation(page.locator('[data-thread-item-id="recent-0"]'))).toBe('none');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
      }
      await page.screenshot({ path: info.outputPath(`rail-${mode}-expanded.png`) });
      await page.locator('[data-close-threads]').click();
    }
    await page.evaluate(() => { window.setVisualState('executing'); window.setVisualThreads(); });
    await navigateWorkspace(page, 'threads');
    await threads.nth(1).click();
    await expect(page.locator('[data-thread-item-id="recent-1"]')).toHaveAttribute('aria-current', 'true');
    await expect(page.locator('[data-thread-item-id="recent-0"]')).toHaveAttribute('data-activity', 'executing');
    await page.locator('[data-composer-input]').fill('Keep this draft');
    const compactRail = await page.locator('[data-thread-sidebar]').boundingBox();
    for (const section of ['participants', 'settings']) {
      const destination = page.locator(`[data-inspector-section="${section}"]`);
      await destination.click();
      await expect(page.locator(`[data-inspector-pane="${section}"]`)).toBeVisible();
      await expect(destination).toHaveAttribute('aria-current', 'page');
      await expect(page.locator('[data-contextual-inspector]:visible h2')).toBeFocused();
      await expect(page.locator('[data-conversation-area]')).toBeVisible();
      expect(await page.locator('[data-thread-sidebar]').boundingBox()).toEqual(compactRail);
      await expect.poll(() => page.locator('[data-drawer-moving]').count()).toBe(0);
      const content = await page.locator('[data-contextual-inspector]:visible').boundingBox();
      // The panel never overlaps the toolbar: below it on a desktop, above it on a phone.
      expect(content.y >= compactRail.y + compactRail.height - 1 || content.y + content.height <= compactRail.y + 1).toBe(true);
      expect(content.x + content.width).toBeLessThanOrEqual(width);
      await expect(page.locator('[data-thread-item-id="recent-0"]')).toHaveAttribute('data-activity', 'executing');
      await destination.click();
      await expect(page.locator(`[data-inspector-pane="${section}"]`)).toBeVisible();
      await page.screenshot({ path: info.outputPath(`destination-${section}.png`) });
    }
    await navigateWorkspace(page, 'threads');
    await threads.nth(1).click();
    await expect(page.locator('[data-conversation-area]')).toBeVisible();
    await expect(page.locator('[data-composer-input]')).toHaveValue('Keep this draft');
    await expect(page.locator('[data-contextual-inspector]:visible')).toHaveCount(0);
    await expect(page.locator('[data-thread-item-id="recent-1"]')).toHaveAttribute('aria-current', 'true');
    // A long history uses the gap without moving the fixed destination controls.
    await page.evaluate(() => window.setVisualThreads(30));
    const settingsBefore = await page.locator('[data-inspector-section="settings"]').boundingBox();
    await navigateWorkspace(page, 'threads');
    // The drawer's body scrolls the history; the drawer's heading and the bar stay put.
    const list = page.locator('[data-threads-dialog] .pool-drawer-body');
    expect(await list.evaluate(node => node.scrollHeight > node.clientHeight)).toBe(true);
    await list.hover();
    await page.mouse.wheel(0, 300);
    await expect.poll(() => list.evaluate(node => node.scrollTop)).toBeGreaterThan(0);
    await page.locator('[data-thread-item-id="recent-29"]').scrollIntoViewIfNeeded();
    await expect(page.locator('[data-thread-item-id="recent-29"]')).toBeInViewport();
    expect(await page.locator('[data-inspector-section="settings"]').boundingBox()).toEqual(settingsBefore);
    const listBox = await list.boundingBox();
    const dialogBox = await page.locator('[data-threads-dialog]').boundingBox();
    expect(listBox.y + listBox.height).toBeLessThanOrEqual(dialogBox.y + dialogBox.height + 1);
    await page.screenshot({ path: info.outputPath('rail-overflow.png') });
  });
}

test('answer measurements and bottom-centered thread badges stay stable while loading', async ({ page }, info) => {
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  for (const width of [1440, 390]) for (const theme of ['light', 'dark']) {
    await page.setViewportSize({ width, height: 900 });
    await installConversation(page, theme);
    await page.evaluate(() => window.setVisualState('loading'));
    const row = page.locator('[data-message-role=assistant]');
    const bounds = () => page.evaluate(() => {
      const box = selector => {
        const node = document.querySelector(selector); if (!node) return null;
        const { x, width } = node.getBoundingClientRect(); return { x, width };
      };
      return { transcript: box('[data-chat-transcript]'), composer: box('[data-composer-area]'), details: box('[data-message-role=assistant] [data-execution-trigger]'), copy: box('[data-message-role=assistant] [data-copy-message]') };
    });
    await page.evaluate(() => window.setVisualMessages('Question', ''));
    const initial = await bounds();
    await page.evaluate(() => window.setVisualState('completed'));
    await page.evaluate(() => window.setVisualMessages('Question', 'A longer answer. '.repeat(700)));
    await page.evaluate(() => window.setVisualTiming({ generatedTokenCount: 256, totalMs: 21700 }));
    // Columns and the details control keep their place as the answer and its measurements arrive.
    const settled = await bounds();
    for (const key of ['transcript', 'composer']) expect(settled[key]).toEqual(initial[key]);
    // The live status becomes a receipt with a different label; its leading edge stays aligned.
    expect(settled.details.x).toBe(initial.details.x);
    expect(settled.details.x + settled.details.width).toBeLessThanOrEqual(settled.transcript.x + settled.transcript.width);
    expect(settled.copy).not.toBeNull();
    if (width <= 760) await expect(row.locator('.pool-readouts')).toBeHidden();
    else await expect(row.locator('.pool-readouts')).toBeVisible();
    const metric = row.locator('[data-metric="tokens"]');
    await expect(metric).toHaveText('256 tokens');
    const details = row.locator('[data-execution-trigger]');
    await details.focus();
    await details.press('Enter');
    await expect(page.locator('[data-inspected-activity]')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-inspected-activity]')).not.toBeVisible();
    await page.evaluate(() => window.setVisualThreads(4));
    const thread = page.locator('[data-thread-item-id="recent-1"]');
    await expect(thread.locator('[data-thread-monogram]')).toHaveText('R');
    for (const expanded of [false, true]) {
      if (expanded) await navigateWorkspace(page, 'threads');
      const badge = await thread.evaluate(node => {
        const icon = node.querySelector('[data-thread-monogram]').getBoundingClientRect();
        const mark = node.querySelector('[data-thread-mark=unread]').getBoundingClientRect();
        return { center: Math.abs(icon.x + icon.width / 2 - mark.x - mark.width / 2), below: mark.y >= icon.y + icon.height / 2 };
      });
      expect(badge.center).toBeLessThan(1); expect(badge.below).toBe(true);
    }
    await page.locator('[data-close-threads]').click();
    await page.evaluate(() => window.setVisualMessages('What should we watch?', 'A short list based on your shared preferences.'));
    await page.screenshot({ path: info.outputPath(`cohesive-${width}-${theme}.png`) });
  }
});

for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
  test(`one composer chooser stays reachable at ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport);
    await page.goto('/');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await installConversation(page, 'light');
    await page.evaluate(() => window.setVisualSupply(3));
    await expect(page.locator('[data-production-shared]')).toHaveCount(0);
    await expect(page.locator('[data-open-model]')).toHaveCount(1);
    const composer = await page.locator('[data-composer-area]').boundingBox();
    expect(composer.y + composer.height).toBeLessThanOrEqual(viewport.height);
    const area = await page.locator('[data-conversation-area]').boundingBox();
    expect(area.y + area.height - composer.y - composer.height).toBeLessThanOrEqual(24);
    expect(Math.abs(composer.x + composer.width / 2 - viewport.width / 2)).toBeLessThanOrEqual(1);
    await expect(page.locator('[data-composer-area] [data-starting-prompt]')).toHaveCount(3);
    const input = await page.locator('[data-composer-input]').boundingBox();
    const send = await page.locator('[data-composer-send]').boundingBox();
    // Send sits below the text, at the right end of the controls row.
    const field = await page.locator('[data-composer-field]').boundingBox();
    expect(send.y).toBeGreaterThanOrEqual(input.y + input.height - 1);
    expect(send.x + send.width).toBeGreaterThanOrEqual(field.x + field.width - 24);
    for (const prompt of await page.locator('[data-starting-prompt]').all()) {
      await prompt.scrollIntoViewIfNeeded();
      expect(await prompt.evaluate(node => node.scrollHeight <= node.clientHeight)).toBe(true);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('home-composer.png'), fullPage: true });
  });
}

for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }, { width: 320, height: 740 }]) {
  test(`integrated composer and contextual inspection at ${viewport.width}`, async ({ page }, info) => {
    await page.setViewportSize(viewport); await page.goto('/');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'dark');
    await page.evaluate(() => window.setVisualState('completed'));
    const input = page.locator('[data-composer-input]'); await input.fill('Keep my exact draft');
    await input.evaluate(node => node.setSelectionRange(5, 9));
    const field = await page.locator('[data-composer-field]').boundingBox();
    const text = await input.boundingBox();
    for (const selector of ['[data-open-model]', '[data-composer-send]']) {
      const rect = await page.locator(selector).boundingBox();
      expect(rect.y).toBeGreaterThanOrEqual(text.y + text.height);
      expect(rect.x).toBeGreaterThanOrEqual(field.x); expect(rect.x + rect.width).toBeLessThanOrEqual(field.x + field.width);
      expect(rect.height).toBeGreaterThanOrEqual(44);
    }
    const chatBefore = await page.locator('[data-conversation-area]').boundingBox();
    await page.locator('[data-inspector-section="conversation"]').click();
    await expect(page.locator('[data-conversation-area]')).toBeVisible();
    await expect(page.locator('[data-contextual-inspector]:visible')).toBeVisible();
    const chat = await page.locator('[data-conversation-area]').boundingBox(), pane = await page.locator('[data-contextual-inspector]:visible').boundingBox();
    if (viewport.width > 760) {
      // The drawer lies over the page: the conversation keeps its box, and the composer ends before the drawer begins.
      expect(chat).toEqual(chatBefore);
      await expect.poll(async () => { const open = await page.locator('[data-composer-field]').boundingBox(); return open.x + open.width; }).toBeLessThanOrEqual(pane.x);
    } else { expect(pane.x).toBeGreaterThanOrEqual(0); expect(pane.y + pane.height).toBeLessThanOrEqual(viewport.height); }
    expect(await page.locator('[data-inspector-route]').evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    await page.screenshot({ path: info.outputPath('conversation-inspection.png') });
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-inspector-section="conversation"]')).toBeFocused();
    await expect(input).toHaveValue('Keep my exact draft');
    expect(await input.evaluate(node => [node.selectionStart, node.selectionEnd])).toEqual([5, 9]);
    await page.locator('[data-open-model]').click();
    await expect(page.locator('[data-model-picker-close]')).toBeInViewport();
    await expect(page.locator('[data-change-model]')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  });
}

test('browser storage leases prevent removal across tabs until every owner releases', async ({ page, context }) => {
  await context.route('**/storage-proof.html', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Storage lock proof</title>' }));
  await page.goto('/storage-proof.html');
  const other = await context.newPage(); await other.goto('/storage-proof.html');
  for (const tab of [page, other]) await tab.evaluate(async () => {
    const { retainModelStorage } = await import('/infrastructure/model-storage-lock.js');
    window.releaseStorageProof = await retainModelStorage();
  });
  const attempt = () => page.evaluate(async () => {
    const { withUnusedModelStorage } = await import('/infrastructure/model-storage-lock.js');
    try { return await withUnusedModelStorage(() => 'unused'); } catch (error) { return error.message; }
  });
  expect(await attempt()).toContain('in use');
  await page.evaluate(() => window.releaseStorageProof()); expect(await attempt()).toContain('in use');
  await other.evaluate(() => window.releaseStorageProof()); expect(await attempt()).toBe('unused'); await other.close();
});

// Both drawers stay open together only where each fits in a page margin (BOTH_DRAWERS_MIN_WIDTH, 1576 px).
for (const width of [1600, 1280, 390, 320]) test(`two drawers preserve conversation and history at ${width}`, async ({ page }, info) => {
  const both = width >= 1576;
  await page.setViewportSize({ width, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, width === 390 ? 'dark' : 'light');
  await page.evaluate(() => { window.setVisualState('completed'); window.setVisualThreads(); });
  const input = page.locator('[data-composer-input]'), left = page.locator('[data-threads-dialog]'), right = page.locator('[data-contextual-inspector]:visible');
  await input.fill('Preserve this draft'); await input.evaluate(node => { window.originalComposer = node; node.setSelectionRange(3, 7); });
  await navigateWorkspace(page, 'threads'); await expect(left).toBeVisible();
  await expect(page.locator('[data-show-active] input')).toBeChecked();
  await navigateWorkspace(page, 'settings'); await expect(right).toBeVisible();
  if (both) { await expect(left).toBeVisible(); await expect(page).toHaveURL(/view=settings&threads=open/); }
  else { await expect(left).toBeHidden(); await expect(page).toHaveURL(/view=settings$/); }
  await expect(page.locator('[data-conversation-area]')).toBeVisible();
  const computers = page.locator('[data-workspace-view="computers"]');
  await computers.focus(); await computers.press('Enter');
  await expect(page.locator('[data-inspector-pane="participants"]')).toBeVisible();
  await expect(page.locator('[data-inspector-tab]')).toHaveCount(0);
  await page.goBack(); await expect(page.locator('[data-inspector-pane="settings"]')).toBeVisible();
  await page.goForward(); await expect(page.locator('[data-inspector-pane="participants"]')).toBeVisible();
  await expect.poll(() => right.getAttribute('data-drawer-moving')).toBeNull();
  const l = await left.boundingBox(), r = await right.boundingBox(), c = await page.locator('[data-conversation-area]').boundingBox();
  expect(r.x).toBeGreaterThanOrEqual(0); expect(r.x + r.width).toBeLessThanOrEqual(width);
  expect(c.width).toBeGreaterThan(0);
  if (both) {
    // The composer sits between the two drawers; neither covers it.
    const field = await page.locator('[data-composer-field]').boundingBox();
    expect(field.x).toBeGreaterThanOrEqual(l.x + l.width); expect(field.x + field.width).toBeLessThanOrEqual(r.x);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.screenshot({ path: info.outputPath(`two-drawers-${width}.png`) });
  await page.locator('[data-close-inspector]:visible').click();
  if (both) await page.locator('[data-close-threads]').click();
  await expect(input).toHaveValue('Preserve this draft');
  expect(await input.evaluate(node => [node === window.originalComposer, node.selectionStart, node.selectionEnd])).toEqual([true, 3, 7]);
});

test('drawers open mirrored, reverse without stale hiding, and respect reduced motion', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 900 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  const threads = page.locator('[data-threads-dialog]'), settings = page.locator('[data-inspector-pane="settings"]');
  await navigateWorkspace(page, 'threads');
  await navigateWorkspace(page, 'settings');
  await expect(threads).toBeVisible(); await expect(settings).toBeVisible();
  // Each drawer enters from its own side: the start drawer from the left, the end drawer from the right.
  const starts = await page.evaluate(() => [...document.querySelectorAll('.pool-drawer:not([hidden])')].map(node => {
    const name = getComputedStyle(node).animationName;
    const rule = [...document.styleSheets].flatMap(sheet => { try { return [...sheet.cssRules]; } catch { return []; } })
      .find(item => item.type === CSSRule.KEYFRAMES_RULE && item.name === name);
    return rule?.findRule('from')?.style.clipPath ?? null;
  }));
  // A reveal from the drawer's own edge: the box never moves, so nothing beside it shifts while it opens.
  expect(starts).toEqual(['inset(0px 100% 0px 0px)', 'inset(0px 0px 0px 100%)']);
  // Rapid reversals settle on the last state, with nothing left hidden or half-moved.
  for (let i = 0; i < 5; i++) {
    await page.locator('[data-close-threads]').click(); await navigateWorkspace(page, 'threads');
    await page.locator('[data-inspector-pane="settings"] [data-close-inspector]').click(); await navigateWorkspace(page, 'settings');
  }
  await expect(threads).toBeVisible(); await expect(settings).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('[data-close-threads]').click(); await navigateWorkspace(page, 'threads');
  expect(await page.locator('.pool-drawer').evaluateAll(nodes => nodes.flatMap(node => node.getAnimations()).length)).toBe(0);
  await page.locator('[data-close-threads]').click();
  await page.locator('[data-inspector-pane="settings"] [data-close-inspector]').click();
  await expect(threads).toBeHidden(); await expect(settings).toBeHidden();
});

test('answer inspection stays bound to the selected receipt as later answers arrive', async ({ page }) => {
  await page.goto('/'); await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  await page.evaluate(() => { window.setVisualState('completed'); window.setVisualTiming({ generatedTokenCount: 256, totalMs: 21700, firstTokenMs: 250, prefillMs: 200 }); });
  await page.locator('[data-execution-trigger]:visible').click();
  const detail = page.locator('[data-inspector-context-detail]');
  await expect(detail).toContainText('Selected answer used 1,024 tokens');
  await page.evaluate(() => window.addLaterAnswer());
  await expect(detail).toContainText('Selected answer used 1,024 tokens');
  await expect(page.locator('[data-inspected-activity]')).toContainText('768');
  await expect(page.locator('[data-inspected-activity]')).toContainText('First token0.25 s');
  await page.locator('[data-close-inspector]:visible').click();
  await page.locator('[data-execution-trigger]:visible').last().click();
  await expect(detail).toContainText('Selected answer used 168 tokens');
  await expect(page.locator('[data-inspected-activity]')).toContainText('123');
  await expect(page.locator('[popover]')).toHaveCount(0);
});

for (const width of [1280, 390, 320]) test(`composer stays anchored across discovery and loading at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  const input = page.locator('[data-composer-input]'), field = page.locator('[data-composer-field]');
  await input.fill('Keep this draft');
  const before = await field.boundingBox();
  // Transactional status stays outside the field and never changes its height.
  const anchors = () => page.evaluate(() => {
    const box = selector => document.querySelector(selector).getBoundingClientRect();
    const status = document.querySelector('[data-model-status]');
    return { text: box('[data-composer-input]').toJSON(), field: box('[data-composer-field]').toJSON(),
      status: !status || status.hidden ? null : status.getBoundingClientRect().toJSON() };
  });
  const start = await anchors();
  for (const mode of ['preparing', 'unavailable', 'completed', 'loading', 'executing']) {
    await page.evaluate(mode => window.setVisualState(mode), mode);
    const box = await field.boundingBox(), now = await anchors();
    expect(box.y + box.height).toBe(before.y + before.height);
    expect(now.text.height).toBe(start.text.height);
    if (now.status) expect(now.status.bottom <= now.field.top || now.status.top >= now.field.bottom).toBe(true);
    expect(box.height).toBeCloseTo(before.height, 1);
  }
  await input.fill('A deliberately multiline draft\n'.repeat(6));
  expect((await field.boundingBox()).height).toBeGreaterThan(before.height);
  const expanded = await field.boundingBox();
  await page.evaluate(() => window.setVisualMetrics({}));
  expect(await field.boundingBox()).toEqual(expanded);
  await page.screenshot({ path: info.outputPath(`stable-composer-${width}.png`) });
});


for (const width of [1440, 390, 320]) test(`discovered models stay in the sole composer picker at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'dark');
  const field = page.locator('[data-composer-field]'), before = await field.boundingBox();
  // Each tap is an explicit choice: it applies, closes the sheet and is kept as more computers appear.
  for (const count of [1, 3, 8]) {
    await page.evaluate(count => window.setVisualSupply(count), count);
    if (count === 1) await expect(page.locator('[data-composer-model-name]')).toHaveAttribute('data-composer-model-name', 'Ready model 0');
    await expect(page.locator('[data-production-shared]')).toHaveCount(0);
    await page.locator('[data-open-model]').click();
    await expect(page.locator('[data-next-model] input[type=radio]')).toHaveCount(count);
    const last = page.locator('[data-next-model] input[type=radio]').last();
    await last.scrollIntoViewIfNeeded();
    await last.click();
    await expect(page.locator('[data-model-picker]')).toBeHidden();
    await expect(page.locator('[data-composer-model-name]')).toHaveAttribute('data-composer-model-name', `Ready model ${count - 1}`);
    await expect(page.locator('[data-composer-send]')).toBeEnabled();
    expect(await field.boundingBox()).toEqual(before);
    if (count === 3) await page.screenshot({ path: info.outputPath(`complete-models-${width}.png`) });
  }
  await page.locator('[data-open-model]').click();
  await expect(page.locator('[data-next-model] input:checked')).toHaveValue('ready-7');
});

for (const width of [1440, 390]) test(`one brand and one drawer new-thread action at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'dark');
  await page.evaluate(() => window.setVisualSupply(3));
  await expect(page.locator('[data-new-thread]')).toHaveCount(1);
  await expect(page.locator('[data-thread-sidebar] [data-new-thread]')).toHaveCount(0);
  await navigateWorkspace(page, 'threads');
  await expect(page.locator('[data-threads-dialog]')).toHaveAccessibleName('Threads');
  await expect(page.locator('[data-threads-dialog] h2, [data-threads-dialog] .pool-seven-main')).toHaveCount(0);
  await expect(page.locator('[data-new-thread]')).toBeFocused();
  await expect(page.locator('[data-drawer-moving]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath(`single-drawer-header-${width}.png`) });
  await page.locator('[data-new-thread]').click();
  await expect(page.locator('[data-threads-dialog]')).toBeHidden();
  await expect(page.locator('[data-composer-input]')).toBeFocused();
});


test('unchanged provider updates preserve a reader near the transcript bottom', async ({ page }) => {
  await page.goto('/'); await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  await page.evaluate(async () => {
    await document.fonts.ready; window.setVisualState('completed');
    window.setVisualMessages('Question', 'A paragraph of the answer.\n\n'.repeat(100));
  });
  const stream = page.locator('[data-chat-transcript]');
  const before = await stream.evaluate(node => { node.scrollTop = node.scrollHeight - node.clientHeight - 50; return node.scrollTop; });
  expect(before).toBeGreaterThan(0);
  for (let i = 0; i < 3; i++) await page.evaluate(() => window.setVisualMetrics({}));
  expect(await stream.evaluate(node => node.scrollTop)).toBe(before);
});


test('composer narrows beside an open drawer and returns, without losing text', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  const input = page.locator('[data-composer-input]'), draft = 'Wrapped draft text with several words. '.repeat(6);
  const baseline = (await input.boundingBox()).height;
  await input.fill(draft);
  const wide = await input.boundingBox();
  // At this width the Settings drawer lies over the composer's edge, and the composer gives up that strip: its text
  // has less room, so it may wrap onto more lines and never onto fewer.
  await navigateWorkspace(page, 'settings');
  await expect.poll(async () => (await input.boundingBox()).width).toBeLessThan(wide.width);
  const narrow = await input.boundingBox();
  expect(narrow.x).toBe(wide.x); expect(narrow.height).toBeGreaterThanOrEqual(wide.height);
  await expect(input).toHaveValue(draft);
  await page.locator('[data-close-inspector]:visible').click();
  await expect.poll(async () => { const box = await input.boundingBox(); return [box.width, box.height]; }).toEqual([wide.width, wide.height]);
  await expect(input).toHaveValue(draft);
  await input.fill('Short'); await expect.poll(async () => (await input.boundingBox()).height).toBe(baseline);
});

for (const height of [844, 460]) test(`download progress preserves the composer bottom edge without a file picker at ${height}`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  const field = page.locator('[data-composer-field]'), before = await field.boundingBox();
  for (const phase of ['downloading', 'failed', 'cancelled']) {
    await page.evaluate(phase => window.setVisualAcquisition({ phase, modelId: 'fixture-model', error: 'Download interrupted', progress: { message: 'Receiving model files', receivedBytes: 50, totalBytes: 100 } }), phase);
    const box = await field.boundingBox(); expect(box.height).toBe(before.height); expect(box.y + box.height).toBe(before.y + before.height);
  }
  await expect(page.locator('[data-composer-attach], [data-composer-files]')).toHaveCount(0);
});


test('typing and deleting preserve suggestion space without exposing draft-replacement actions', async ({ page }) => {
  await page.goto('/'); await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'light');
  const prompts = page.locator('[data-starting-prompts]'), input = page.locator('[data-composer-input]');
  const bounds = () => prompts.evaluate(node => { const { y, height } = node.getBoundingClientRect(); return { y, height }; });
  const before = await bounds();
  await input.fill('a'); expect(await bounds()).toEqual(before);
  for (const chip of await prompts.locator('[data-starting-prompt]').all()) { await expect(chip).toHaveAttribute('aria-hidden', 'true'); await expect(chip).not.toBeVisible(); }
  await input.fill(''); expect(await bounds()).toEqual(before);
  for (const chip of await prompts.locator('[data-starting-prompt]').all()) await expect(chip).toBeVisible();
});


for (const width of [1280, 390, 320]) test(`model source, selection and composer agree at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible(); await installConversation(page, 'dark');
  await page.evaluate(() => window.setVisualSources({ local: true }));
  const input = page.locator('[data-composer-input]'), source = page.locator('[data-composer-model-source]');
  const openModel = async () => { await page.locator('[data-open-model]').click();
    if (!await page.locator('[data-model-details]').evaluate(node => node.open)) await page.locator('[data-model-details] > summary').click(); };
  await input.fill('hi'); const field = await page.locator('[data-composer-field]').boundingBox();
  await expect(source).toHaveAttribute('data-composer-model-source', 'This device');
  await openModel();
  await page.locator('[data-execution-choice=network]').click();
  await page.locator('[data-change-model]').click();
  await expect(source).toHaveAttribute('data-composer-model-source', 'Contributors');
  await expect(page.locator('[data-composer-send]')).toBeEnabled();
  // Who can read the prompt is stated in the Answer on sheet, beside the choice, not repeated under the text.
  const disclosure = page.locator('[data-model-picker] [data-sheet-disclosure]');
  await expect(page.locator('[data-composer-field] [data-prompt-disclosure]')).toHaveCount(0);
  await expect(page.locator('[data-download-local]')).toBeHidden();
  // A computer tap applies at once and the sheet stays open for the model list.
  await openModel();
  await expect(disclosure).toBeVisible();
  await expect(disclosure).toContainText('The answering computer can read your prompt');
  await page.locator('[data-execution-choice=local]').click();
  await expect(source).toHaveAttribute('data-composer-model-source', 'This device');
  await page.locator('[data-execution-choice=network]').click();
  await expect(source).toHaveAttribute('data-composer-model-source', 'Contributors');
  await page.locator('[data-model-picker-close]').click();
  await expect(source).toHaveAttribute('data-composer-model-source', 'Contributors');
  await expect(input).toHaveValue('hi');
  await expect(page.locator('[data-open-model]')).toHaveAttribute('aria-label', /Contributors · Qwen 3\.5 0\.8B/);
  await expect(page.locator('[data-open-model]')).toHaveText('Qwen 3.5 0.8B');
  await expect(page.locator('[data-open-model] svg')).toBeVisible();
  await page.screenshot({ path: info.outputPath(`shared-ready-${width}.png`) });
  await page.evaluate(() => window.setVisualSources({ local: true, shared: false }));
  await expect(page.locator('[data-composer-send]')).toBeDisabled();
  // Keep the selection accessible, but don't repeat the unavailable route in the toolbar.
  await expect(source).toHaveText('Qwen 3.5 0.8B');
  await expect(page.locator('[data-open-model]')).toHaveAttribute('aria-label', /Contributors .*Unavailable/);
  await expect(page.locator('[data-model-status]')).toContainText('No eligible computer found');
  await expect(page.locator('[data-route-alternatives]')).toHaveCount(0);
  await expect(page.locator('[data-download-local]')).toBeHidden();
  await expect(page.locator('[data-retry-connection]')).toHaveCount(0);
  expect(await page.locator('[data-composer-field]').boundingBox()).toEqual(field);
  await page.screenshot({ path: info.outputPath(`shared-departed-${width}.png`) });
  await openModel();
  await expect(page.locator('[data-execution-choice=network] input')).toBeChecked();
  // The list keeps its order; the stored model says why Contributors cannot answer and offers this device instead.
  await expect(page.locator('[data-choice-group="local"]')).toContainText('Qwen 3.5 0.8B');
  await expect(page.locator('[data-model-picker] [data-next-model-status]')).toContainText('It is on this device');
  await expect(page.locator('[data-change-model]')).toHaveText('Use this device');
  await page.locator('[data-execution-choice=local]').click();
  await page.locator('[data-change-model]').click();
  await expect(source).toHaveAttribute('data-composer-model-source', 'This device');
  await expect(page.locator('[data-composer-send]')).toBeEnabled();
  await expect(input).toHaveValue('hi');
  await page.screenshot({ path: info.outputPath(`this-device-${width}.png`) });
});

for (const width of [1440, 390, 320]) test(`focused chat controls: help, picker and one answer status at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height: 844 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'light');
  await page.evaluate(() => { window.setVisualState('executing'); window.setVisualMessages('Check the formatter.', ''); });
  const status = page.locator('[data-message-role=assistant] [data-tool-status]');
  await expect(page.locator('[data-message-role=assistant] [data-execution-trigger]')).toHaveText('Generating');
  await expect(page.locator('[data-composer-stop]')).toBeVisible();
  expect(await status.evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('pool-dot-pulse');
  await page.screenshot({ path: info.outputPath(`progress-${width}.png`), fullPage: true });
  await page.locator('[data-composer-stop]').click();
  await expect(page.locator('[data-composer-stop]')).toBeHidden();
  await expect(page.locator('[data-message-role=assistant] [data-system-status]')).toContainText('Stopped');

  await expect(page.locator('[data-open-control-help]')).toHaveCount(0);

  await page.evaluate(() => { window.setVisualState('empty'); window.setVisualSupply(24); });
  const opener = page.locator('[data-open-model]');
  await page.locator('[data-composer-input]').focus();
  await opener.hover();
  await expect(page.getByRole('tooltip')).toBeHidden();
  await opener.focus();
  await expect(page.getByRole('tooltip')).toBeHidden();
  await opener.press('Enter');
  const picker = page.locator('[data-model-picker]');
  await expect(picker).toBeVisible();
  await expect(picker.locator('[data-model-details]')).not.toHaveAttribute('open');
  await expect(picker.locator('[data-next-model] input:checked')).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(picker.locator('[data-next-model] input:checked')).toBeFocused();
  expect(await picker.locator('[data-choice-facts]:visible').count()).toBe(0);
  await expect(picker.locator('[data-change-model]')).toBeInViewport();
  await picker.locator('[data-model-details] > summary').click();
  await expect(picker.locator('[data-execution-location]')).toBeVisible();
  await expect(picker.locator('[data-change-model]')).toBeInViewport();
  await page.screenshot({ path: info.outputPath(`picker-${width}.png`), fullPage: true });
  await picker.locator('[data-model-details] > summary').click();
  await picker.locator('[data-model-picker-close]').click();
  await expect(opener).toBeFocused();
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(1);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(() => window.setVisualState('executing'));
  expect(await status.evaluate(node => getComputedStyle(node, '::before').animationName)).toBe('none');
});


test('a model’s computer count opens the matching hardware and returns to the draft', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'light');
  await page.evaluate(() => {
    const peers = ['intel', 'apple', 'unrelated'].map((peerId, index) => ({
      peerId, model: index < 2 ? 'fixture-model' : 'other-model',
      modelIdentity: 'sha256:' + 'a'.repeat(64), readiness: 'ready',
      hasInference: true, availableSlots: 1, hardware: { vendor: peerId }
    }));
    window.setVisualSources({ peers });
  });
  const draft = page.locator('[data-composer-input]');
  await draft.fill('Return to this draft');
  await page.locator('[data-open-model]').click();
  const picker = page.locator('[data-model-picker]');
  const count = picker.locator('[data-inspect-model-providers]');
  await expect(count).toHaveAttribute('aria-label', /2 computers/);
  await count.click();
  const pane = page.locator('[data-inspector-pane="participants"]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('[data-computer-id]:not([data-local-roster-computer]):visible')).toHaveCount(2);
  await expect(pane.locator('[data-computer-id="unrelated"]')).toBeHidden();
  // The reported GPU is among the computer's facts (its name is generated from its ID and never says intel).
  const computer = pane.locator('[data-computer-id="intel"]');
  await computer.click();
  const details = page.locator('[data-computer-details-dialog]');
  await expect(details).toContainText(/intel/i);
  await details.getByRole('button', { name: 'Close' }).click();
  await navigateWorkspace(page, 'chat');
  await expect(draft).toHaveValue('Return to this draft');
  await expect(draft).toBeInViewport();
});

test('model preview and inference privacy commit independently', async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'dark', { network: false });
  await page.evaluate(() => window.setVisualSupply(4));
  const opener = page.locator('[data-open-model]');
  const original = await opener.innerText();
  await opener.click();
  const picker = page.locator('[data-model-picker]');
  await picker.locator('[data-choice-key]').nth(1).click();
  await expect(picker).toBeVisible();
  await expect(picker.locator('[data-execution-location]')).toBeVisible();
  await expect(picker.locator('[data-choice-key]').nth(1).locator('.pool-option-mark')).toBeVisible();
  await expect(picker.locator('[data-choice-key]').nth(1).locator('input')).toHaveCSS('opacity', '0');
  await expect(picker.locator('[data-privacy-controls]')).toHaveCount(0);
  await picker.screenshot({ path: info.outputPath('model-picker.png') });
  await picker.locator('[data-model-picker-close]').click();
  await expect(picker).toBeHidden();
  expect(await opener.innerText()).toBe(original);
  // One sheet chooses the computer and model; protection and placement are the composer's "Who can read it" chip.
  await page.locator('[data-open-model]').click();
  await expect(picker.locator('[data-execution-choice=local] input')).toBeChecked();
  await picker.screenshot({ path: info.outputPath('answer-on-sheet.png') });
  await picker.locator('[data-model-picker-close]').click();
  await expect(picker).toBeHidden();
  await page.locator('[data-composer-field] [data-open-privacy]').click();
  const privacy = page.locator('[data-privacy-dialog]');
  // The answer comes first; a protection with no alternative is not a choice.
  await expect(privacy.locator('[data-privacy-answer]')).toHaveText('Nothing leaves this device.');
  await expect(privacy.locator('[data-privacy-protection]')).toHaveCount(0);
  await privacy.locator('[data-privacy-detail] > summary').click();
  // Where it runs: a local conversation runs on this device; "Only your devices" is a separate participants choice.
  await expect(privacy.locator('[data-privacy-route][value=local]')).toBeChecked();
  await expect(privacy.locator('[data-privacy-own-devices]')).toBeDisabled();
  await expect(privacy.locator('[data-privacy-route][value=split-local-edges]')).toHaveCount(0);
  await privacy.locator('[data-privacy-route][value=auto]').check();
  await expect(privacy.locator('[data-preset-note=standard]')).toContainText('model identity, timing and message sizes');
  await privacy.screenshot({ path: info.outputPath('privacy-picker.png') });
  await privacy.locator('[data-privacy-cancel]').click();
  await expect(picker).toBeHidden();
});

test('touch help and model choices work without hover', async ({ browser }, info) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 1 });
  const page = await context.newPage();
  try {
    await page.goto(process.env.REPLOID_E2E_BASE_URL || 'http://localhost:8000');
    await expect(page.locator('[data-chat-workspace]')).toBeVisible();
    await installConversation(page, 'dark');
    await page.evaluate(() => { window.setVisualState('completed'); window.setVisualTiming({ generatedTokenCount: 92, totalMs: 5000 }); });
    await expect(page.locator('[data-message-role=assistant] [data-metric="tokens"]')).toBeHidden();
    await page.locator('[data-message-role=assistant] [data-execution-trigger]').tap();
    await expect(page.locator('[data-inspected-activity]')).toContainText('Output tokens92');
    await page.locator('[data-close-inspector]:visible').tap();
    await page.locator('[data-open-model]').tap();
    await expect(page.locator('[data-model-picker]')).toBeVisible();
    await expect(page.locator('[data-model-details]')).not.toHaveAttribute('open');
    await page.locator('[data-model-picker-close]').tap();
    await expect(page.locator('[data-open-model]')).toBeFocused();
  } finally { await context.close(); }
});

test('a fresh mobile pairing link opens one action and returns to the workspace menu', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  const fragment = new URLSearchParams({ pair: 'B'.repeat(24), host: 'peer:' + 'a'.repeat(24), name: 'Studio' });
  await page.goto('/#' + fragment);
  const pairing = page.getByRole('dialog', { name: 'Connect to Studio' });
  await expect(pairing).toBeVisible();
  // One action in the footer; the header carries only Close.
  await expect(pairing.locator('.pool-dialog-footer').getByRole('button')).toHaveCount(1);
  await expect(pairing.getByRole('button', { name: 'Connect' })).toBeFocused();
  await expect(pairing.getByText('Desktop ID:', { exact: false })).toBeHidden();
  await expect(page.locator('[data-threads-dialog]')).toBeHidden();
  await expect(page.locator('[data-contextual-inspector]:visible')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pairing).toBeHidden();
  await expect(page).not.toHaveURL(/#pair=/);

  const chats = await workspaceControl(page, 'threads');
  await expect(chats).not.toHaveAttribute('href', /#pair=/);
  await chats.click();
  const drawer = page.locator('[data-threads-dialog]');
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Menu', exact: true })).toBeFocused();
  await navigateWorkspace(page, 'computers');
  await expect(page.locator('[data-network-workspace]')).toBeVisible();
  await expect(page.getByText('Pair a computer', { exact: true })).toBeVisible();
  await navigateWorkspace(page, 'chat');
  await expect(page.locator('[data-composer-input]')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});

test('the pairing screen handles desktop approval, link failure and cancellation', async ({ page }) => {
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await page.evaluate(async () => {
    const { mountPoolday } = await import('/ui/react/app.js');
    const { createChatSession } = await import('/host/chat-session.js');
    // A pairing link is read when the product opens, so each start mounts it on a fixture host with the link in place.
    window.startPairingFixture = () => {
      const url = new URL(location.href);
      url.hash = new URLSearchParams({ pair: 'B'.repeat(24), host: 'peer:' + 'a'.repeat(24), name: 'Studio' }).toString();
      history.replaceState(history.state, '', url);
      window.pairingClicks = 0;
      const ownerPairing = {
        state: () => ({ transportPath: 'relayed' }),
        pair: ({ signal }) => {
          window.pairingSignal = signal;
          window.pairingClicks++;
          return new Promise((resolve, reject) => { window.approvePairing = resolve; window.rejectPairing = reject; });
        },
        unpair: async () => {}
      };
      const session = createChatSession({ storage: null });
      const root = document.createElement('div');
      document.body.replaceChildren(root);
      mountPoolday(root, { host: { chat: { ...session, ownerPairing }, close: () => session.close() } });
    };
  });
  await page.evaluate(() => window.startPairingFixture());
  const pairing = page.locator('[data-owner-pairing-link]');
  expect(await page.evaluate(() => window.pairingClicks)).toBe(0);
  await pairing.getByRole('button', { name: 'Connect' }).click();
  await expect(pairing.getByRole('heading')).toHaveText('Approve on your desktop');
  await expect(pairing.getByRole('button', { name: 'Waiting for approval…' })).toBeDisabled();
  await page.evaluate(() => window.approvePairing({ hostLabel: 'Studio' }));
  await expect(pairing.getByRole('heading')).toHaveText('Paired with Studio');
  await pairing.getByText('Details', { exact: true }).click();
  await expect(pairing.getByText('Connection: relayed')).toBeVisible();
  await pairing.getByRole('button', { name: 'Done' }).click();
  await expect(pairing).toHaveCount(0);

  await page.evaluate(() => window.startPairingFixture());
  await pairing.getByRole('button', { name: 'Connect' }).click();
  await page.evaluate(() => window.rejectPairing(new Error('Pairing code expired.')));
  await expect(pairing.getByRole('heading')).toHaveText('Couldn’t connect');
  await expect(pairing.getByText('Open a new pairing link from your desktop.')).toBeVisible();
  await expect(pairing.getByText('Pairing code expired.')).toBeHidden();
  await expect(page).not.toHaveURL(/#pair=/);
  await pairing.getByRole('button', { name: 'Done' }).click();
  await expect(pairing).toHaveCount(0);

  await page.evaluate(() => window.startPairingFixture());
  await pairing.getByRole('button', { name: 'Connect' }).click();
  await page.keyboard.press('Escape');
  await expect(pairing).toHaveCount(0);
  expect(await page.evaluate(() => window.pairingSignal.aborted)).toBe(true);
});

// The owner's report: the sheet grew and shrank as availability arrived and as choices changed.
// After first paint its box must not move or resize, whatever loads or is chosen inside it.
for (const [width, height] of [[1280, 900], [390, 844]]) test(`Answer on keeps its size and place while availability loads and choices change at ${width}`, async ({ page }, info) => {
  await page.setViewportSize({ width, height }); await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'dark', { network: false });
  await page.evaluate(() => window.setVisualCatalog({ phase: 'searching' }));
  await page.locator('[data-open-model]').click();
  const picker = page.locator('[data-model-picker]');
  await expect(picker).toBeVisible();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const box = () => picker.evaluate(node => { const { x, y, width, height } = node.getBoundingClientRect(); return { x, y, width, height }; });
  await settle();
  const first = await box(), steps = [];
  const record = async label => { await settle(); steps.push({ label, ...await box() }); };
  for (const update of [{ phase: 'busy' }, { phase: 'ready' }, { phase: 'ready', providers: 2 }, { phase: 'searching' },
    { phase: 'ready', desktop: true }, { phase: 'ready' }]) {
    await page.evaluate(update => window.setVisualCatalog(update), update);
    await record('availability ' + JSON.stringify(update));
  }
  await picker.locator('[data-model-details] > summary').click(); await record('details open');
  await picker.locator('[data-execution-choice=network]').click(); await record('contributors');
  await picker.locator('[data-execution-choice=local]').click(); await record('this device');
  await picker.locator('[data-next-model] input:checked').focus();
  for (const key of ['ArrowDown', 'ArrowDown', 'ArrowDown', 'ArrowUp', 'ArrowUp']) { await page.keyboard.press(key); await record(key); }
  await page.evaluate(() => window.setVisualCatalog({ phase: 'searching' })); await record('capacity departs');
  await picker.locator('[data-model-details] > summary').click(); await record('details closed');
  const moved = steps.map(step => ({ label: step.label, dx: step.x - first.x, dy: step.y - first.y, dw: step.width - first.width, dh: step.height - first.height }));
  await info.attach('answer-on-boxes.json', { body: JSON.stringify({ first, moved }, null, 2), contentType: 'application/json' });
  expect(moved.filter(step => step.dx || step.dy || step.dw || step.dh)).toEqual([]);
});

for (const network of [true, false]) test(`phone composer keeps the same controls and positions across retry and completion (${network ? 'contributors' : 'this device'})`, async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'dark', { network });
  const toolbar = page.locator('[data-composer-toolbar]');
  const controls = ['[data-open-model]', '[data-open-privacy]', '[data-composer-audience]'];
  const positions = () => Promise.all(controls.map(async selector => {
    const item = toolbar.locator(selector);
    await expect(item).toBeVisible();
    return (await item.boundingBox()).x;
  }));
  await page.evaluate(() => window.setVisualState('completed'));
  const before = await positions();
  const send = toolbar.locator('[data-composer-send]');
  await expect(send).toBeVisible();
  const actionX = (await send.boundingBox()).x;
  await page.evaluate(() => window.setVisualState('executing'));
  const stop = toolbar.locator('[data-composer-stop]');
  await expect(stop).toBeVisible();
  expect(await positions()).toEqual(before);
  expect((await stop.boundingBox()).x).toBeCloseTo(actionX, 0);
  await expect(page.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(1);
  await expect(page.locator('[data-composer-input]')).toHaveAttribute('placeholder', 'Message…');
  await stop.click();
  await expect(send).toBeVisible();
  expect(await positions()).toEqual(before);
});

for (const width of [320, 390]) test(`Answer on keeps row columns and footer steady at ${width}px`, async ({ page }) => {
  await page.setViewportSize({ width, height: 844 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await expect(page.locator('[data-chat-workspace]')).toBeVisible();
  await installConversation(page, 'dark', { network: false });
  await page.evaluate(() => window.setVisualCatalog({ phase: 'ready', providers: 1 }));
  await page.locator('[data-open-model]').click();
  const picker = page.locator('[data-model-picker]');
  const model = picker.locator('[data-model-choice="qwen-35b"]');
  await expect(model).toBeVisible();
  const settle = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const measure = () => picker.evaluate(node => {
    const bounds = element => {
      const { x, y, width, height } = element.getBoundingClientRect();
      return { x, y, width, height };
    };
    const row = node.querySelector('[data-model-choice="qwen-35b"]');
    const title = row.querySelector('.pool-row-title'), status = row.querySelector('.pool-row-status');
    const mark = row.querySelector('.pool-option-mark'), action = row.parentElement.querySelector(':scope > .pool-option-action');
    const centerY = element => { const { y, height } = bounds(element); return y + height / 2; };
    return {
      sheet: bounds(node),
      footer: bounds(node.querySelector('.pool-dialog-footer')),
      send: bounds(node.querySelector('[data-change-model]')),
      row: bounds(row),
      titleLeft: bounds(title).x,
      markRight: bounds(mark).x + bounds(mark).width,
      centered: [title, status, mark, action].filter(Boolean).every(element => Math.abs(centerY(element) - centerY(row)) <= 1),
    };
  });
  await settle();
  const first = await measure();
  expect(first.centered).toBe(true);
  await page.evaluate(() => window.setVisualCatalog({ phase: 'ready', providers: 2 }));
  await expect(model).toContainText('2 computers');
  await settle();
  expect(await measure()).toEqual(first);
  // Busy makes the footer advise the next action and changes the status text from ready to busy.
  await page.evaluate(() => window.setVisualCatalog({ phase: 'busy', providers: 2 }));
  await settle();
  expect(await measure()).toEqual(first);
});

  });
}
