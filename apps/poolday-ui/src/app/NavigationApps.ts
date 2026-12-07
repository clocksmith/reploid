import type { Scope } from '@reploid/poolday-dom';
import { Badge, List, createDetailSheet, createListItem } from '@reploid/poolday-ui';
import { navigationApps, pendingChanges } from '../features/shell/infrastructure/navigationApps';
import { settingsStrings as t } from '../l10n/settings';

export function navigationAppsMenu(scope: Scope | undefined, host: object): HTMLDivElement {
  const rows = navigationApps().map(app => {
    const props = { icon: app.icon, title: app.label, href: app.href,
      data: { 'data-pool-nav-id': app.id, 'data-pool-route-link': app.href, 'data-pool-changes': app.id === 'improve' } };
    return { app, props, row: createListItem(props) };
  });
  const changes = rows.find(route => route.app.id === 'improve')!;
  let revision = 0;
  return createDetailSheet(scope, { title: t.apps, closeLabel: t.close, icon: 'menu',
    data: { 'data-navigation-apps': true }, children: List({ children: rows.map(({ row }) => row.element) }),
    onOpenChange(open) {
      const active = ++revision;
      if (!open) return;
      changes.row.update(changes.props);
      void pendingChanges(host).then(count => {
        if (scope?.disposed || revision !== active || !count) return;
        changes.row.update({ ...changes.props, label: t.changesAwaiting(count), trailing: Badge({ tone: 'pending', children: String(count) }) });
      }).catch(() => { /* The route stays usable if the count is unavailable. */ });
    },
  }).element;
}
