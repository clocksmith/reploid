import { useEffect, useRef, useState } from '@reploid/poolday-dom';
import { Button, Disclosure, Facts, Notice, Row, SingleChoice, Stack, StatusLine, Text } from '@reploid/poolday-ui';
import { computers as strings } from '../../../l10n/computers';
import type { ComputersServices, DiagnosticPath, DiagnosticProgress, DiagnosticResult } from '../domain/services';

const t = strings.diagnostics;
const paths = [{ value: 'direct', title: t.direct }, { value: 'relayed', title: t.relayed }] as const;
const label = (path: string | null) => paths.find(option => option.value === path)?.title ?? t.unknown;
const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

function EchoReceipt({ progress, result, failed }: { readonly progress: DiagnosticProgress | null; readonly result: DiagnosticResult | null; readonly failed: boolean }) {
  if (!progress && !result) return null;
  const incomplete = failed ? t.no : t.waiting;
  return <Facts items={[
    [t.requestId, result?.requestId ?? progress?.requestId ?? ''],
    [t.sent, t.queued],
    [t.received, result || progress?.stage === 'received' ? t.yes : incomplete],
    [t.reply, result ? t.yes : incomplete],
    ...(result ? [[t.observed, label(result.path)], [t.elapsed, `${Math.round(result.elapsedMs)} ms`]] as const : []),
  ]} />;
}

export function ConnectionDiagnostics({ owner, online }: { readonly owner: ComputersServices['owner']; readonly online: boolean }) {
  const details = owner.connectionDetails();
  const [requested, setRequested] = useState<DiagnosticPath>(details.path === 'relayed' ? 'relayed' : 'direct');
  const [progress, setProgress] = useState<DiagnosticProgress | null>(null);
  const [result, setResult] = useState<DiagnosticResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const relayUnavailable = requested === 'relayed' && details.path !== 'relayed' && details.relayUnavailable;
  const send = async () => {
    setError('');
    setStatus('');
    setProgress(null);
    setResult(null);
    setBusy(true);
    try {
      const next = await owner.testConnection(requested, (update) => {
        if (live.current) setProgress(update);
      });
      if (!live.current) return;
      setResult(next);
      setStatus(next.passed ? t.passed : next.path ? t.mismatch : t.unverified);
    } catch (cause) {
      if (live.current) setError(errorMessage(cause));
    } finally {
      if (live.current) setBusy(false);
    }
  };
  const retryRelay = async () => {
    setRetrying(true);
    setError('');
    setStatus('');
    try {
      await owner.retryRelay();
      if (!live.current) return;
      if (!owner.connectionDetails().relayUnavailable) setStatus(t.relayReady);
    } catch (cause) {
      if (live.current) setError(errorMessage(cause));
    } finally {
      if (live.current) setRetrying(false);
    }
  };
  return (
    <Stack gap="sm" data={{ 'data-connection-diagnostics': true }}>
      <Text as="h3" variant="heading">{t.title}</Text>
      {online ? (
        <>
          <SingleChoice label={t.transport} value={requested} options={paths} disabled={busy} onChange={(value) => {
            if (value === 'direct' || value === 'relayed') { setRequested(value); setStatus(''); }
          }} />
          <Text variant="caption" muted>{t.transportHelp}</Text>
          <Facts items={[[t.messageType, t.echo]]} />
          <Row>
            {relayUnavailable ? (
              <Button label={t.retryRelay} onPress={retrying ? undefined : () => void retryRelay()} />
            ) : (
              <Button label={t.send} onPress={busy ? undefined : () => void send()} />
            )}
          </Row>
          <Notice tone="pending">{relayUnavailable ? t.relayUnavailable : null}</Notice>
        </>
      ) : <Text variant="small">{t.offline}</Text>}
      <EchoReceipt progress={progress} result={result} failed={!!error} />
      <StatusLine>{status}</StatusLine>
      <Notice tone="error">{error || null}</Notice>
      <Disclosure quiet summary={t.connection}>
        <Facts items={[[t.observed, label(details.path)], [t.introductions, details.introductions || t.unknown]]} />
      </Disclosure>
    </Stack>
  );
}
