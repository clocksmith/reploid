import type { Child, Scope } from '@reploid/poolday-dom';
import type { ConversationPort } from '../domain/conversation';
import { openConversation } from './conversationContext';

export type ConversationProviderProps = {
  readonly create: () => ConversationPort;
  readonly children: Child | ((port: ConversationPort) => Child);
};

/**
 * Gives the conversation screens their controller for as long as the workspace is mounted: it is
 * created when the workspace mounts and disposed (saving the draft) when it goes away.
 */
export function ConversationProvider(
  { create, children }: ConversationProviderProps,
  scope?: Scope,
): Child {
  const port = scope ? openConversation(scope, create) : create();
  return typeof children === 'function' ? children(port) : children;
}
