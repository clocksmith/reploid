import { useState, useSyncExternalStore } from '@reploid/poolday-dom';
import { Badge, Button, Disclosure, Field, List, ListItem, Row, Stack, StatusLine, Text, Toggle } from '@reploid/poolday-ui';
import type { SettingsChoices, SettingsServices, Store, WebSearchPort, WebSearchView } from '../../domain/services';
import { settingsStrings as t } from '../../../../l10n/settings';

const useStore = <T,>(store: Store<T>) => useSyncExternalStore(store.subscribe, store.getState);
const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/** Built-in search keeps per-answer confirmation; a configured personal MCP server uses the stored on/off permission. */
export function WebSearchSettings({ port, choices }: { readonly port: WebSearchPort; readonly choices: SettingsChoices }) {
  const view = useStore(port);
  const [config, setConfig] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const attempt = (work: () => void) => {
    try {
      setStatus(null);
      work();
    } catch (cause) {
      setStatus(message(cause));
    }
  };
  return (
    <Stack gap="sm" data={{ 'data-web-search-settings': true }}>
      <Toggle
        icon="search"
        title={choices.webSearch.label}
        help={choices.webSearch.help}
        status={view.reason || view.disclosure}
        checked={view.requested}
        disabled={view.disabled}
        onChange={(on) => attempt(() => port.setEnabled(on, view.recipientKey))}
        data={{ 'data-web-search-toggle': true }}
      />
      {view.fix && (
        <Row>
          <Button variant="quiet" label={view.fix} onPress={() => setConfig(true)} data={{ 'data-web-search-fix': true }} />
        </Row>
      )}
      <Disclosure quiet open={config} onToggle={setConfig} summary={t.searchServer} data={{ 'data-web-search-config': true }}>
        <SearchConfiguration key={JSON.stringify([view.url, view.tool, view.credentialId])} view={view} port={port} choices={choices} />
      </Disclosure>
      {status && <StatusLine>{status}</StatusLine>}
    </Stack>
  );
}

/** Changing recipients in another tab discards drafts, including unsaved credentials. */
function SearchConfiguration({ view, port, choices }: { readonly view: WebSearchView; readonly port: WebSearchPort; readonly choices: SettingsChoices }) {
  const [url, setUrl] = useState(view.url);
  const [tool, setTool] = useState(view.tool);
  const [token, setToken] = useState('');
  const [removeToken, setRemoveToken] = useState(false);
  const [issue, setIssue] = useState('');
  const credentialConfigured = Boolean(view.credentialId);
  const changed = url.trim() !== view.url || tool.trim() !== view.tool || token !== '' || removeToken;
  return (
    <Stack gap="sm">
      <Field type="url" label={choices.searchServer.label} help={choices.searchServer.help} placeholder="https://" value={url} onChange={(next) => { setUrl(next); setToken(''); setRemoveToken(false); }} autoComplete="off" data={{ 'data-web-search-url': true }} />
      <Field type="password" label={t.token} placeholder={url === view.url && !removeToken ? view.tokenPlaceholder : ''} value={token} onChange={(next) => { setToken(next); setRemoveToken(false); }} autoComplete="off" data={{ 'data-web-search-token': true }} />
      {credentialConfigured && !removeToken && url === view.url && <Button variant="quiet" label={t.withoutToken} onPress={() => { setToken(''); setRemoveToken(true); }} />}
      <Field label={choices.searchTool.label} help={choices.searchTool.help} placeholder={t.toolPlaceholder} value={tool} onChange={setTool} autoComplete="off" data={{ 'data-web-search-tool': true }} />
      <Row justify="end">
        <Button variant="quiet" label={t.checkServer} disabled={changed || !view.url} onPress={() => {
          try { setIssue(''); port.check(view.recipientKey); } catch (cause) { setIssue(message(cause)); }
        }} data={{ 'data-web-search-check': true }} />
        <Button label={t.save} disabled={!changed} onPress={() => {
          try {
            port.configure({ url, tool, ...(removeToken || token ? { token } : {}) }, view.recipientKey);
            setToken('');
            setRemoveToken(false);
            setIssue('');
          } catch (cause) {
            setIssue(message(cause));
          }
        }} data={{ 'data-web-search-save': true }} />
      </Row>
      <StatusLine data={{ 'data-web-search-status': true }}>{issue || view.status}</StatusLine>
    </Stack>
  );
}

/** Changes, Examples and Experiments: routes outside the workspace. */
export function AppShortcuts({ services }: { readonly services: SettingsServices }) {
  const awaiting = useStore(services.changesAwaiting);
  const titles = { improve: t.changes, examples: t.examples, experiments: t.experiments } as const;
  const icons = { improve: 'activity', examples: 'copy', experiments: 'model' } as const;
  return (
    <Stack gap="xs" data={{ 'data-settings-apps': true }}>
      <Text variant="label" muted>
        {t.apps}
      </Text>
      <List>
        {services.apps.map((app) => (
          <ListItem
            key={app.id}
            icon={icons[app.id]}
            title={titles[app.id]}
            href={app.href}
            label={app.id === 'improve' && awaiting > 0 ? t.changesAwaiting(awaiting) : undefined}
            trailing={app.id === 'improve' && awaiting > 0 ? <Badge tone="pending">{String(awaiting)}</Badge> : undefined}
            data={{ 'data-pool-route-link': app.href, 'data-pool-nav-id': app.id, 'data-pool-changes': app.id === 'improve' }}
          />
        ))}
      </List>
    </Stack>
  );
}
