import { useSyncExternalStore } from 'react';
import { BarButton, IconButton, WorkspaceBar, WorkspaceHeader } from '@reploid/poolday-ui';
import { compactWorkspace, subscribeViewport } from '../features/shell/infrastructure/workspaceLocation';
import type { WorkspaceView } from '../features/shell/domain/navigation';
import { conversation } from '../l10n/conversation';
import { strings } from '../l10n/strings';

const t = strings.workspace;
export const useCompactWorkspace = () => useSyncExternalStore(subscribeViewport, compactWorkspace, () => false);

type Destination = Exclude<WorkspaceView, 'conversation'>;
type Page = 'chat' | 'computers' | 'settings';
type Links = {
  readonly hrefOf: (view: Destination) => string;
  readonly press: (view: Destination) => void;
};

const useDestination = (current: Page | undefined, { hrefOf, press }: Links) => (view: Destination) => ({
  label: t[view], href: hrefOf(view), onPress: () => press(view), current: view === current,
});

/** The desktop header, and the menu of a specialist page on phones. Every page shares these destination links. */
export function WorkspaceNavigation({ phone, current, ...links }: Links & { readonly phone: boolean; readonly current?: Page }) {
  const destination = useDestination(current, links);
  return (
    <WorkspaceBar label={t.destinations} compactLabel={phone ? t.menu : undefined}
      data={current ? { 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true } : { 'data-app-bar': true }}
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

/** The phone's workspace header: one drawer for everything else, the way back to the conversation, and a new thread. */
export function PhoneHeader({ current, open, onMenu, onChat, onNewThread }: {
  readonly current: Page;
  readonly open: boolean;
  readonly onMenu: () => void;
  readonly onChat: () => void;
  readonly onNewThread: () => void;
}) {
  return (
    <WorkspaceHeader
      label={t.destinations}
      data={{ 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true }}
      start={<>
        <IconButton label={t.menu} icon="menu" expanded={open} controls="workspace-threads" onPress={onMenu}
          data={{ 'data-workspace-menu': true, 'data-workspace-view': 'threads', 'data-toggle-thread-rail': true }} />
        {current !== 'chat' && <IconButton label={t.chat} icon="back" onPress={onChat} data={{ 'data-workspace-view': 'chat' }} />}
      </>}
      end={<IconButton label={conversation.threads.newThread} icon="compose" onPress={onNewThread} data={{ 'data-header-new-thread': true }} />}
    />
  );
}

/** The other pages, at the end of the phone's drawer. */
export function DrawerDestinations({ current, ...links }: Links & { readonly current: Page }) {
  const destination = useDestination(current, links);
  return (
    <>
      <BarButton icon="peers" {...destination('computers')} data={{ 'data-workspace-view': 'computers', 'data-inspector-section': 'participants' }} />
      <BarButton icon="settings" {...destination('settings')} data={{ 'data-workspace-view': 'settings', 'data-inspector-section': 'settings' }} />
    </>
  );
}
