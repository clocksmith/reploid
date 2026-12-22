// @vitest-environment happy-dom
// Where a visitor is: which page an address opens, where the four destinations lead, what Back returns to, and what a
// page that stays built costs while another page shows.
import { createScope, type Scope } from '@reploid/poolday-dom';
import { createWorkspacePage, createDialog, TabBar, createTabBarLink } from '@reploid/poolday-ui';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPageScope } from '../../../apps/poolday-ui/src/app/pageScope';
import { createPlace } from '../../../apps/poolday-ui/src/app/place';
import { DESTINATIONS, destinationOf, HOME, parseView } from '../../../apps/poolday-ui/src/features/shell/domain/navigation';
import { hrefFor, readLocation } from '../../../apps/poolday-ui/src/features/shell/infrastructure/workspaceLocation';

const at = (address: string) => window.history.replaceState(null, '', address);
const address = () => window.location.pathname + window.location.search;

let scope: Scope;
beforeEach(() => { at('/'); scope = createScope(); });
afterEach(() => { scope.dispose(); document.body.replaceChildren(); });

describe('addresses', () => {
  it('opens Mesh first, and Chat where an address was made for asking', () => {
    expect(DESTINATIONS).toEqual(['computers', 'jobs', 'chat', 'settings']);
    expect(HOME).toBe('computers');
    for (const [from, view] of [['/', 'computers'], ['/?view=nothing', 'computers'], ['/network', 'computers'], ['/work', 'chat'],
      ['/?view=chat', 'chat'], ['/?view=jobs', 'jobs'], ['/?view=threads', 'threads'], ['/?view=settings', 'settings']] as const) {
      at(from);
      expect([from, readLocation().view]).toEqual([from, view]);
    }
    expect(parseView(null, 'chat')).toBe('chat');
    expect(['threads', 'conversation', 'jobs'].map((view) => destinationOf(view as 'jobs'))).toEqual(['chat', 'chat', 'jobs']);
  });

  it('names a page only when it is not the one the address opens anyway, and keeps the room', () => {
    at('/?swarm=room&swarmToken=secret&view=settings');
    expect(hrefFor({ view: 'computers', threads: false })).toBe('/?swarm=room&swarmToken=secret');
    expect(hrefFor({ view: 'chat', threads: false })).toBe('/?swarm=room&swarmToken=secret&view=chat');
    at('/work?server=http%3A%2F%2Flocalhost%3A1');
    expect(hrefFor({ view: 'chat', threads: false })).toBe('/work?server=http%3A%2F%2Flocalhost%3A1');
    expect(hrefFor({ view: 'computers', threads: false })).toBe('/work?server=http%3A%2F%2Flocalhost%3A1&view=computers');
    at('/network');
    expect(hrefFor({ view: 'jobs', threads: false })).toBe('/?view=jobs');
  });
});

describe('place', () => {
  it('returns Mesh to the part it was left on, and pressing it there goes to its first screen', () => {
    const changed = vi.fn();
    const place = createPlace(scope, readLocation(), changed);
    place.go({ view: 'computers', threads: false, tab: 'contribute' });
    place.press('chat');
    expect([place.location().view, place.meshPart()]).toEqual(['chat', 'contribute']);
    expect(place.hrefOf('computers')).toBe('/?tab=contribute');
    place.press('computers');
    expect(place.location().tab).toBe('contribute');
    place.press('computers');
    expect([place.location().tab, place.meshPart(), address()]).toEqual([undefined, 'network', '/']);
    expect(changed).toHaveBeenCalledTimes(4);
  });

  it('drops the model Mesh was narrowed to once the visitor leaves its first screen', () => {
    const place = createPlace(scope, readLocation(), () => {});
    const filter = { selectionId: 'm', providers: [] } as unknown as Parameters<typeof place.setFilter>[0];
    place.setFilter(filter);
    place.go({ view: 'computers', threads: false });
    expect(place.filter()).toBe(filter);
    place.press('jobs');
    expect(place.filter()).toBeNull();
  });

  it('follows Back, and stops following once its scope ends', () => {
    const changed = vi.fn();
    const place = createPlace(scope, readLocation(), changed);
    place.press('settings');
    at('/?view=jobs');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(place.location().view).toBe('jobs');
    scope.dispose();
    at('/?view=chat');
    window.dispatchEvent(new PopStateEvent('popstate'));
    expect(place.location().view).toBe('jobs');
    expect(changed).toHaveBeenCalledTimes(2);
  });
});

describe('a page that stays built while another shows', () => {
  const source = () => {
    const listeners = new Set<(value: number) => void>();
    return { listeners, subscribe: (listener: (value: number) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      send: (value: number) => { for (const listener of listeners) listener(value); } };
  };

  it('hears nothing while hidden, then only the latest news, once', () => {
    const page = createPageScope(scope), news = source(), heard: number[] = [], nested: number[] = [];
    page.scope.subscribe(news.subscribe, (value: number) => heard.push(value));
    page.scope.child().subscribe(news.subscribe, (value: number) => nested.push(value));
    news.send(1);
    page.setPaused(true);
    for (const value of [2, 3, 4]) news.send(value);
    expect([heard, nested]).toEqual([[1], [1]]);
    page.setPaused(false);
    expect([heard, nested]).toEqual([[1, 4], [1, 4]]);
    page.setPaused(true);
    page.setPaused(false);
    expect(heard).toEqual([1, 4]);
  });

  it('delivers nothing to a part that was removed while the page was hidden, and leaves no listener behind', () => {
    const page = createPageScope(scope), news = source(), heard: number[] = [];
    const part = page.scope.child();
    part.subscribe(news.subscribe, (value: number) => heard.push(value));
    page.setPaused(true);
    news.send(1);
    part.dispose();
    page.setPaused(false);
    expect(heard).toEqual([]);
    page.scope.subscribe(news.subscribe, () => {});
    scope.dispose();
    expect(news.listeners.size).toBe(0);
  });

  it('leaves the tab order and comes back to where each part was scrolled', () => {
    const props = (shown: boolean, part = 'network') => ({ shown, scroll: true, part, children: null });
    const page = createWorkspacePage(props(true));
    document.body.append(page.element);
    page.element.scrollTop = 240;
    page.update(props(false));
    expect([page.element.hidden, page.element.inert]).toEqual([true, true]);
    page.element.scrollTop = 0;
    page.update(props(true));
    expect([page.element.hidden, page.element.inert, page.element.scrollTop]).toEqual([false, false, 240]);
    page.element.dispatchEvent(new Event('scroll'));
    page.update(props(true, 'contribute'));
    expect(page.element.scrollTop).toBe(0);
    page.update(props(true));
    expect(page.element.scrollTop).toBe(240);
  });

  it('puts an open dialog away with its page, without answering it, and shows it again on return', async () => {
    const onClose = vi.fn();
    const dialog = createDialog(scope, { title: 'Allow once?', open: true, onClose, closeLabel: 'Close', children: null });
    const props = (shown: boolean) => ({ shown, children: dialog.element });
    const page = createWorkspacePage(props(true));
    document.body.append(page.element);
    await Promise.resolve();
    expect(dialog.element.open).toBe(true);
    page.update(props(false));
    await Promise.resolve();
    expect(dialog.element.open).toBe(false);
    page.update(props(true));
    await Promise.resolve();
    expect(dialog.element.open).toBe(true);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('bottom bar', () => {
  it('is links with one current page, and says in words what its mark means', () => {
    const onPress = vi.fn();
    const props = { icon: 'activity' as const, label: 'Jobs', href: '/?view=jobs', onPress, current: false, mark: null as string | null };
    const jobs = createTabBarLink(props);
    document.body.append(TabBar({ label: 'Workspace destinations', children: jobs.element }));
    expect(jobs.element.getAttribute('href')).toBe('/?view=jobs');
    expect(jobs.element.hasAttribute('aria-label')).toBe(false);
    jobs.update({ ...props, current: true, mark: 'Working' });
    expect([jobs.element.getAttribute('aria-current'), jobs.element.getAttribute('aria-label')]).toEqual(['page', 'Jobs, Working']);
    jobs.element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true }));
    expect(onPress).not.toHaveBeenCalled();
    jobs.element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
    expect(onPress).toHaveBeenCalledOnce();
  });
});
