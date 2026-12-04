// The /docs Developer Guide page built from @reploid/poolday-ui primitives.
import { cleanup, render, screen, within } from '@reploid/poolday-dom/testing';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOC_PAGE_COPY, DOC_REFERENCES, DOC_SECTIONS } from '../../../apps/poolday-ui/src/features/docs/domain/docsContent';
import { DocsPage } from '../../../apps/poolday-ui/src/features/docs/presentation/DocsPage';

afterEach(cleanup);

describe('developer guide (/docs)', () => {
  it('renders custom wordmark, all sections, navigator, theme toggle, and primitive-only classes', async () => {
    const onTheme = vi.fn();
    const { container } = render((scope) => DocsPage({ theme: 'dark', onTheme }, scope));

    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('pool-home');
    expect(root.dataset.poolTheme).toBe('dark');
    expect(root.querySelector('[data-wordmark] svg.pool-wordmark-svg')).toBeTruthy();
    expect(screen.getByRole('heading', { level: 1, name: DOC_PAGE_COPY.title })).toBeTruthy();

    for (const section of DOC_SECTIONS) {
      expect(document.querySelector(`[data-doc-section="${section.id}"]`)).toBeTruthy();
    }
    expect(document.querySelector('[data-doc-section="references"]')).toBeTruthy();
    for (const doc of DOC_REFERENCES) {
      expect(screen.getByRole('link', { name: new RegExp(doc.title) })).toBeTruthy();
    }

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
