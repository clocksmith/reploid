import { useEffect, useRef, useState } from 'react';
import { Badge, Button, Disclosure, Facts, Field, List, Progress, Row, Section, Stack, StatusLine, Text, Toggle } from '@reploid/poolday-ui';
import type { ComputersServices, ComputersView, PeerView } from '../domain/services';
import { computers as t } from '../../../l10n/computers';

const PENDING_MODEL = 'Model status pending';

/** A local name and a local block for one computer: they change only where this device sends its own requests. */
function LocalPreferences({ peer, services, onError }: { readonly peer: PeerView; readonly services: ComputersServices; readonly onError: (message: string) => void }) {
  const [name, setName] = useState(peer.localName);
  const [edited, setEdited] = useState(false);
  const [busy, setBusy] = useState(false);
  // The connection that names this computer; a block covers every connection of it.
  const own = peer.members[0] ?? { id: peer.id, identity: peer.identity };
  useEffect(() => {
    if (!edited) setName(peer.localName);
  }, [peer.localName, own.identity, edited]);
  const run = (work: () => Promise<unknown>) => {
    setBusy(true);
    work()
      .catch((cause: unknown) => onError(cause instanceof Error ? cause.message : String(cause)))
      .finally(() => setBusy(false));
  };
  return (
    <Disclosure quiet summary={t.network.preferences} data={{ 'data-computer-preferences': true }}>
      {own.identity && (
        <Stack gap="xs" data={{ 'data-computer-rename': true }}>
          <Field
            label={services.choices.computerName.label}
            help={services.choices.computerName.help}
            maxLength={services.choices.computerName.maximumLength}
            autoComplete="off"
            value={name}
            disabled={busy}
            onChange={(value) => {
              setName(value);
              setEdited(true);
            }}
            data={{ 'data-computer-name-input': true }}
          />
          <Row>
            <Button variant="quiet" label={t.network.saveName} onPress={busy ? undefined : () => run(async () => {
              await services.preferences.rename(own.id, name, own.identity);
              setEdited(false);
            })} />
          </Row>
        </Stack>
      )}
      <Stack gap="xs" data={{ 'data-computer-block': true }}>
        <Toggle
          title={services.choices.blockedComputer.label}
          help={services.choices.blockedComputer.help}
          checked={peer.blocked}
          status={peer.blocked ? peer.blockNote : undefined}
          disabled={busy}
          onChange={blocked => run(async () => {
            for (const member of peer.members.length ? peer.members : [{ id: peer.id, identity: peer.identity }]) await services.preferences.setBlocked(member.id, blocked, member.identity);
          })}
          controlData={{ 'data-computer-block-toggle': true }}
        />
      </Stack>
    </Disclosure>
  );
}

/** One computer on the network: its status, model and reported GPU, then its connection and contribution facts. */
function PeerRow({ peer, model, preferences, services, onError, local = false }: {
  readonly peer: PeerView;
  readonly model: { readonly label: string; readonly value: string };
  readonly preferences: boolean;
  readonly services: ComputersServices;
  readonly onError: (message: string) => void;
  readonly local?: boolean;
}) {
  return (
    <Stack gap="xs" data={{ 'data-computer-id': peer.id, 'data-local-roster-computer': local, 'data-computer-connections': peer.members.map((member) => member.id).join(' '), 'data-peer-phase': peer.phase, 'data-computer-state': peer.state, 'data-blocked': String(peer.blocked), 'data-quiet': String(peer.quiet), 'data-computer-reachable': String(peer.reachable), 'data-computer-eligibility': peer.eligibility }}>
      <Row justify="between">
        <Text variant="small" data={{ 'data-computer-name': true }}>
          {peer.name}
        </Text>
        <Badge tone={peer.tone} data={{ 'data-computer-status': true }}>
          {peer.status}
        </Badge>
      </Row>
      <Facts items={[[t.network.offers, peer.offers], [model.label, model.value], ...(peer.hardware ? [[t.network.gpu, peer.hardware] as const] : []), ...peer.selection,
        ...(peer.outputTokens ? [[t.network.tokensProvided, peer.outputTokens.provided], [t.network.tokensConsumed, peer.outputTokens.consumed]] as const : [])]} />
      {peer.detail && (
        <Text variant="caption" muted data={{ 'data-computer-detail': true }}>
          {peer.detail}
        </Text>
      )}
      {peer.progress && <Progress label={peer.status} value={peer.progress.value} max={peer.progress.max} />}
      <Disclosure quiet summary={t.network.details} data={{ 'data-computer-details': true }}>
        <Facts items={peer.connection} />
        <Text variant="small">{t.network.contribution}</Text>
        <Facts items={peer.usage} />
        <Disclosure quiet summary={t.network.technicalIds} data={{ 'data-computer-identifiers': true }}>
          <Facts items={peer.ids} />
        </Disclosure>
        {preferences && <LocalPreferences peer={peer} services={services} onError={onError} />}
      </Disclosure>
    </Stack>
  );
}

const rosterId = (peer: PeerView) => peer.rosterId ?? peer.id;

/** Keep previously discovered computers in place as their activity or primary connection changes. */
function useRosterOrder(peers: ComputersView['peers']) {
  const order = useRef(new Map<string, number>());
  const position = useRef(0);
  const present = new Set(peers.map(rosterId));
  for (const id of order.current.keys()) if (!present.has(id)) order.current.delete(id);
  for (const id of present) if (!order.current.has(id)) order.current.set(id, position.current++);
  return [...peers].sort((a, b) => (order.current.get(rosterId(a)) ?? 0) - (order.current.get(rosterId(b)) ?? 0));
}

/** Public network: the discovery connection, the computers it found and how many can answer now. */
export function PublicNetwork({ view, services, onClearFilter, onError }: {
  readonly view: ComputersView;
  readonly services: ComputersServices;
  readonly onClearFilter: () => void;
  readonly onError: (message: string) => void;
}) {
  const [showQuiet, setShowQuiet] = useState(false);
  // A computer whose status is pending keeps showing the model it last reported.
  const lastModels = useRef(new Map<string, string>());
  const modelOf = (peer: PeerView) => {
    const id = rosterId(peer);
    if (peer.model !== PENDING_MODEL) {
      lastModels.current.set(id, peer.model);
      return { label: t.network.model, value: peer.model };
    }
    const last = lastModels.current.get(id);
    return last ? { label: t.network.lastModel, value: last } : { label: t.network.model, value: peer.model };
  };
  const visible = useRosterOrder(view.peers).filter((peer) => showQuiet || !peer.quiet);
  const local = view.localPeer;
  return (
    <Section title={t.network.title}>
      <List>
        <Toggle
          icon="peers"
          title={services.choices.publicNetwork.label}
          help={services.choices.publicNetwork.help}
          status={view.connection.label}
          checked={view.connection.on}
          onChange={() => void services.network.toggleConnection()}
          data={{ 'data-mesh-connect': true, 'data-connection-label': view.connection.label }}
        />
        <StatusLine data={{ 'data-connection-detail': true }}>{view.connection.detail}</StatusLine>
        {view.filterLabel && (
          <Row justify="between" data={{ 'data-roster-filter': true }}>
            <Text variant="small">{view.filterLabel}</Text>
            <Button variant="quiet" label={t.network.showAll} onPress={onClearFilter} data={{ 'data-clear-roster-filter': true }} />
          </Row>
        )}
        <Text variant="small" muted data={{ 'data-peer-readiness': true }}>
          {view.readiness}
        </Text>
        <Stack gap="md" data={{ 'data-insp-device-list': true }}>
          {local && <PeerRow local peer={local} model={modelOf(local)} preferences={false} services={services} onError={onError} />}
          {view.empty ? (
            <Text variant="small" muted>
              {view.empty}
            </Text>
          ) : (
            visible.map((peer) => (
              <PeerRow key={rosterId(peer)} peer={peer} model={modelOf(peer)} preferences={view.diagnostic.available} services={services} onError={onError} />
            ))
          )}
        </Stack>
        {view.quiet && (
          <Row>
            <Button variant="quiet" label={showQuiet ? view.quiet.hide : view.quiet.show} expanded={showQuiet} onPress={() => setShowQuiet((value) => !value)} data={{ 'data-quiet-computers': true }} />
          </Row>
        )}
        {view.peers.length > 0 && (
          <Disclosure quiet summary={t.network.usageHelp} data={{ 'data-computer-usage-help': true }}>
            <Text variant="small" muted>
              {t.network.usageScope}
            </Text>
          </Disclosure>
        )}
        {view.connection.privateScope && (
          <Row>
            <Button variant="quiet" label={t.network.invite} onPress={() => void services.network.copyInvite()} data={{ 'data-mesh-invite': true }} />
          </Row>
        )}
      </List>
    </Section>
  );
}
