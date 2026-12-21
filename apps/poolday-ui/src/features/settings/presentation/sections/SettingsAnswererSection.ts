import { createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  Row,
  Section,
  Stack,
  createButton,
  createField,
  createStatusLine,
  errorMessage,
  type ControlHandle,
} from '@reploid/poolday-ui';
import { chosenServerCopy as t } from '../../../../l10n/chosenServer';
import type { AnswererPort } from '../../domain/services';

export type AnswererSectionProps = {
  readonly port: AnswererPort;
};

/**
 * Who answers this page: the network, or a Node server on this computer (`?server=`). Choosing either reloads the
 * page; an address the page would refuse stays here with the reason and changes nothing.
 */
export function createAnswererSection(
  scope: Scope,
  initialProps: AnswererSectionProps,
): ControlHandle<HTMLElement, AnswererSectionProps> {
  let props = initialProps;
  let address = props.port.server ?? '';
  let error = '';

  const choose = (): void => {
    try {
      props.port.useServer(address);
    } catch (cause) {
      error = errorMessage(cause);
      if (!scope.disposed) sync();
    }
  };
  const fieldProps = () => ({
    label: t.address,
    type: 'url' as const,
    value: address,
    placeholder: t.example,
    autoComplete: 'off',
    spellCheck: false,
    error: error || undefined,
    onChange: (value: string) => { address = value; if (error) { error = ''; sync(); } },
    data: { 'data-server-address': true } as const,
  });
  const current = createStatusLine({ data: { 'data-answered-by': 'network' }, children: '' });
  const field = createField(fieldProps());
  const useServer = createButton({ label: t.useServer, onPress: choose, data: { 'data-use-server': true } });
  const useNetwork = createButton({ variant: 'quiet', label: t.useNetwork, onPress: () => props.port.useNetwork(), data: { 'data-use-network': true } });
  const networkSlot = createSlot();
  const actions = Row({ gap: 'sm', children: [useServer.element, networkSlot] });

  const sync = (): void => {
    const { server } = props.port;
    current.update({ data: { 'data-answered-by': server ?? 'network' }, children: server ? t.server(server) : t.network });
    field.update(fieldProps());
    useServer.update({ label: t.useServer, onPress: choose, data: { 'data-use-server': true } });
    useNetwork.update({ variant: 'quiet', label: t.useNetwork, onPress: () => props.port.useNetwork(), data: { 'data-use-network': true } });
    // Going back to the network is offered only while a server answers.
    setChildren(networkSlot, server ? useNetwork.element : null);
  };

  sync();
  const element = Section({
    title: t.title,
    data: { 'data-settings-answerer': true },
    children: Stack({ gap: 'sm', children: [current.element, field.element, actions] }),
  });
  return { element, update(next) { props = next; sync(); } };
}
