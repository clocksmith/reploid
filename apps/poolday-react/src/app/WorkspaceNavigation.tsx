import { useSyncExternalStore } from 'react';
import { BarButton, WorkspaceBar } from '@reploid/poolday-ui';
import { compactWorkspace, subscribeViewport } from '../features/shell/infrastructure/workspaceLocation';
import type { WorkspaceView } from '../features/shell/domain/navigation';
import { strings } from '../l10n/strings';

const t = strings.workspace;
export const useCompactWorkspace = () => useSyncExternalStore(subscribeViewport, compactWorkspace, () => false);

type Destination = Exclude<WorkspaceView, 'conversation'>;

/** All workspace pages share these destination links, including their addresses and active state. */
export function WorkspaceNavigation({ phone, current, threads = false, hrefOf, press }: {
  readonly phone: boolean;
  readonly current?: 'chat' | 'computers' | 'settings';
  readonly threads?: boolean;
  readonly hrefOf: (view: Destination) => string;
  readonly press: (view: Destination) => void;
}) {
  const destination = (view: Destination) => ({
    label: t[view], href: hrefOf(view), onPress: () => press(view), current: view === current,
  });
  return (
    <WorkspaceBar label={t.destinations} compactLabel={phone ? t.menu : undefined}
      data={current ? { 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true } : { 'data-app-bar': true }}
      action={phone && current === 'chat' ? (
        <BarButton icon="threads" {...destination('threads')} controls="workspace-threads" current={threads}
          data={{ 'data-workspace-view': 'threads', 'data-toggle-thread-rail': true }} />
      ) : undefined}
      lead={<>
        <BarButton icon="chat" {...destination('chat')} data={{ 'data-workspace-view': 'chat', 'data-pool-route-link': current ? undefined : '/' }} />
        <BarButton icon="peers" {...destination('computers')}
          data={{ 'data-workspace-view': 'computers', 'data-inspector-section': current ? 'participants' : undefined,
            'data-open-network': current ? undefined : true }} />
      </>}>
      <BarButton icon="settings" {...destination('settings')} data={{ 'data-workspace-view': 'settings', 'data-inspector-section': 'settings' }} />
    </WorkspaceBar>
  );
}
