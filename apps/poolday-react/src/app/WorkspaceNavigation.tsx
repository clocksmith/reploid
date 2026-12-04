import { useSyncExternalStore } from '@reploid/poolday-dom';
import { BarButton, IconButton, WorkspaceBar, WorkspaceHeader } from '@reploid/poolday-ui';
import { compactWorkspace, subscribeViewport } from '../features/shell/infrastructure/workspaceLocation';
import type { WorkspaceView } from '../features/shell/domain/navigation';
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

/** The phone's workspace header: one menu that opens navigation and a way back to the conversation. */
export function PhoneHeader({ current, open, onMenu, onChat }: {
  readonly current: Page;
  readonly open: boolean;
  readonly onMenu: () => void;
  readonly onChat: () => void;
}) {
  return (
    <WorkspaceHeader
      label={t.destinations}
      covered={open}
      data={{ 'data-thread-sidebar': true, 'data-chat-rail-toolbar': true }}
      start={<>
        <IconButton label={t.menu} icon="menu" variant="secondary" expanded={open} controls="workspace-threads" onPress={onMenu}
          data={{ 'data-workspace-menu': true, 'data-workspace-view': 'threads', 'data-toggle-thread-rail': true }} />
        {current !== 'chat' && <IconButton label={t.chat} icon="back" onPress={onChat} data={{ 'data-workspace-view': 'chat' }} />}
      </>}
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
