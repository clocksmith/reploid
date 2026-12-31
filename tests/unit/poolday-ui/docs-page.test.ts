// @vitest-environment happy-dom
// The /docs Developer Guide page built with pure prose, code blocks, and links.
import { cleanup, render, screen, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOC_PAGE_COPY, DOC_SECTIONS } from '../../../apps/poolday-ui/src/features/docs/domain/docsContent';
import { DocsPage } from '../../../apps/poolday-ui/src/features/docs/presentation/DocsPage';

afterEach(cleanup);

describe('developer guide (/docs)', () => {
  it('renders custom wordmark, prose sections, copyable code blocks, navigator, and primitive-only classes', async () => {
    const onTheme = vi.fn();
    const { container } = render((scope) => DocsPage({ theme: 'dark', onTheme }, scope));

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('pool-home');
    expect(root.dataset.poolTheme).toBe('dark');
    expect(root.querySelector('[data-wordmark] svg.pool-wordmark-svg')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: DOC_PAGE_COPY.title })).toBeTruthy();

    for (const section of DOC_SECTIONS) {
      const node = document.querySelector(`[data-doc-section="${section.id}"]`) as HTMLElement;
      expect(node).toBeTruthy();
      expect(node.querySelector('.pool-prose-blocks')).toBeTruthy();
    }

    // Pure documentation flow: code blocks with Copy controls and links, without app card/badge chrome.
    expect(root.querySelectorAll('.pool-prose pre')).toHaveLength(5);
    expect(root.querySelectorAll('.pool-prose pre > [data-copy-code]')).toHaveLength(5);
    expect(root.querySelectorAll('.pool-card, .pool-badge, .pool-action-row')).toHaveLength(0);
    expect(screen.getByRole('link', { name: 'Quick Start Guide' }).getAttribute('href')).toContain('docs/QUICK-START.json');

    const nav = screen.getByRole('navigation', { name: DOC_PAGE_COPY.navLabel });
    const current = () => within(nav).getAllByRole('link').filter((link) => link.getAttribute('aria-current'));
    expect(current()).toHaveLength(1);
    await userEvent.click(within(nav).getByRole('link', { name: 'Inference & Streaming API' }));
    expect(current().map((link) => link.textContent)).toEqual(['Inference & Streaming API']);

    expect(screen.getByRole('link', { name: DOC_PAGE_COPY.openApp }).getAttribute('href')).toBe('/');
    expect(screen.getByRole('link', { name: DOC_PAGE_COPY.openDesign }).getAttribute('href')).toBe('/design');

    await userEvent.click(screen.getByRole('radio', { name: DOC_PAGE_COPY.light }));
    expect(onTheme).toHaveBeenCalledWith('light');

    const classes = new Set([...container.querySelectorAll('[class]')].flatMap((node) => [...node.classList]));
    for (const name of classes) expect(name, name).toMatch(/^(pool|btn)-/);
  });
});
