import type { Scope } from '@reploid/poolday-dom';
import type { ConversationPort, ConversationSnapshot } from '../domain/conversation';

/** Opens a conversation controller owned by `scope` and disposes it when `scope` disposes. */
export function openConversation(scope: Scope, create: () => ConversationPort): ConversationPort {
  const port = create();
  scope.onCleanup(() => port.dispose());
  return port;
}

/** Subscribes to conversation snapshot updates on `scope` and returns the current snapshot. */
export function subscribeConversation(
  scope: Scope,
  port: ConversationPort,
  onChange: (snapshot: ConversationSnapshot) => void,
): ConversationSnapshot {
  scope.subscribe(port.subscribe, () => onChange(port.getSnapshot()));
  return port.getSnapshot();
}
