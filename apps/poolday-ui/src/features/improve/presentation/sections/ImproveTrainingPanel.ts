import { createSlot, setChildren } from '@reploid/poolday-dom';
import {
  Button,
  createButton,
  createField,
  createFilePicker,
  createMultiChoice,
  createNotice,
  createSingleChoice,
  createText,
  createToggle,
  Disclosure,
  Row,
  Stack,
  Text,
} from '@reploid/poolday-ui';
import type { ImproveServices, TrainingView } from '../../domain/improve';
import { improve as t } from '../../../../l10n/improve';

function pooledProps(training: TrainingView, getServices: () => ImproveServices) {
  return {
    coord: { label: t.training.coordinator, value: training.coordinator || null, onChange: (v: string) => getServices().setTrainingField('coordinator', v), options: training.peers.map((p) => ({ value: p.id, title: p.name })), data: { 'data-lora-coordinator': true } as const },
    peers: { label: t.training.participants, values: training.selected, onChange: (v: string[]) => getServices().setTrainingField('selected', v), options: training.peers.map((p) => ({ value: p.id, title: p.name, inputData: { 'data-lora-peer': p.id } })), data: { 'data-lora-peers': true } as const },
    contribute: { label: t.training.contribute, onPress: training.disabled ? undefined : () => getServices().contributeRound(), data: { 'data-lora-share': true } as const },
    trainPooled: { label: t.training.trainPooled, onPress: training.disabled ? undefined : () => getServices().trainPooled(), data: { 'data-lora-pool': true } as const },
  };
}

function createPooledDisclosure(initial: TrainingView, getServices: () => ImproveServices) {
  const p = pooledProps(initial, getServices);
  const connectBtn = createButton({ label: t.training.connect, onPress: () => getServices().connectTraining(), data: { 'data-lora-connect': true } });
  const peersSlot = createSlot();
  let emptyText: ReturnType<typeof createText> | null = null;
  let coordChoice: ReturnType<typeof createSingleChoice> | null = null;
  let peersChoice: ReturnType<typeof createMultiChoice> | null = null;
  const contributeBtn = createButton(p.contribute);
  const trainPooledBtn = createButton(p.trainPooled);
  const bodySlot = createSlot();
  setChildren(bodySlot, Text({ variant: 'caption', children: t.training.pooledAbout }), Row({ children: connectBtn.element }), peersSlot, Row({ gap: 'xs', children: [contributeBtn.element, trainPooledBtn.element] }));
  const element = Disclosure({ summary: t.training.pooled, children: bodySlot });

  const update = (training: TrainingView): void => {
    const next = pooledProps(training, getServices);
    if (training.peers.length === 0) {
      coordChoice = null;
      peersChoice = null;
      const msg = `${t.training.coordinator}: ${t.training.connectFirst}`;
      if (!emptyText) {
        emptyText = createText(undefined, { variant: 'small', muted: true, children: msg });
        setChildren(peersSlot, emptyText.element);
      } else emptyText.update({ variant: 'small', muted: true, children: msg });
    } else {
      emptyText = null;
      if (!coordChoice || !peersChoice) {
        coordChoice = createSingleChoice(next.coord);
        peersChoice = createMultiChoice(next.peers);
        setChildren(peersSlot, coordChoice.element, peersChoice.element);
      } else {
        coordChoice.update(next.coord);
        peersChoice.update(next.peers);
      }
    }
    contributeBtn.update(next.contribute);
    trainPooledBtn.update(next.trainPooled);
  };

  update(initial);
  return { element, update };
}

function trainingFieldProps(tr: TrainingView, getServices: () => ImproveServices, onOpenSamples: () => void) {
  return {
    samples: { label: t.training.samples, accept: '.json,application/json', onFiles: (f: File[]) => getServices().chooseSamples(f[0] ?? null), data: { 'data-lora-file': true } as const },
    samplesBtn: { label: t.training.chooseSamples, icon: 'upload' as const, onPress: tr.disabled ? undefined : onOpenSamples },
    adapter: { label: t.training.adapterId, value: tr.adapterId, maxLength: 96, onChange: (v: string) => getServices().setTrainingField('adapterId', v), data: { 'data-lora-id': true } as const },
    version: { label: t.training.version, value: tr.version, onChange: (v: string) => getServices().setTrainingField('version', v), data: { 'data-lora-version': true } as const },
    consent: { title: t.training.consent, status: t.training.consentStatus, checked: tr.consent, onChange: (on: boolean) => getServices().setTrainingField('consent', on), controlData: { 'data-lora-consent': true } as const },
    trainHere: { label: t.training.trainHere, onPress: tr.disabled ? undefined : () => getServices().trainHere(), data: { 'data-lora-local': true } as const },
    status: { data: { 'data-lora-status': true } as const, children: tr.status },
    error: { tone: 'error' as const, data: { 'data-lora-error': true } as const, children: tr.error || null },
  };
}

function syncResumeToggle(
  slot: HTMLElement,
  ref: { current: ReturnType<typeof createToggle> | null },
  tr: TrainingView,
  getServices: () => ImproveServices,
): void {
  if (!tr.checkpoint) {
    if (ref.current) {
      ref.current = null;
      setChildren(slot, null);
    }
    return;
  }
  const rProps = {
    title: t.training.resume,
    status: t.training.checkpoint(tr.checkpoint.id, tr.checkpoint.step),
    checked: tr.resume,
    disabled: tr.disabled,
    onChange: (on: boolean) => getServices().setTrainingField('resume', on),
    controlData: { 'data-lora-resume': true } as const,
  };
  if (!ref.current) {
    ref.current = createToggle(rProps);
    setChildren(slot, ref.current.element);
  } else ref.current.update(rProps);
}

function syncDownloadsSlot(
  slot: HTMLElement,
  ref: { current: HTMLDivElement | null },
  downloads: boolean,
  getServices: () => ImproveServices,
): void {
  if (downloads && !ref.current) {
    ref.current = Row({
      gap: 'xs',
      data: { 'data-lora-downloads': true },
      children: [
        Button({ label: t.training.manifest, icon: 'download', onPress: () => getServices().downloadAdapter('manifest'), data: { 'data-lora-manifest': true } }),
        Button({ label: t.training.weights, icon: 'download', onPress: () => getServices().downloadAdapter('weights'), data: { 'data-lora-weights': true } }),
      ],
    });
    setChildren(slot, ref.current);
  } else if (!downloads && ref.current) {
    ref.current = null;
    setChildren(slot, null);
  }
}

/** LoRA adapter training: samples, the adapter's name and version, consent, then a local or pooled round. */
export function createTrainingPanel(initial: { readonly training: TrainingView; readonly services: ImproveServices }) {
  let currentServices = initial.services;
  const samplesBtn = createButton({ label: t.training.chooseSamples, icon: 'upload' });
  let samplesPicker: ReturnType<typeof createFilePicker>;
  const p = trainingFieldProps(initial.training, () => currentServices, () => samplesPicker.open());
  samplesPicker = createFilePicker({ ...p.samples, children: samplesBtn.element });
  samplesBtn.update(p.samplesBtn);
  const adapterField = createField(p.adapter);
  const versionField = createField(p.version);
  const checkpointSlot = createSlot();
  const resumeRef = { current: null as ReturnType<typeof createToggle> | null };
  const consentToggle = createToggle(p.consent);
  const trainHereBtn = createButton(p.trainHere);
  const stopBtn = createButton({ label: t.training.stop, onPress: () => currentServices.stopTraining(), data: { 'data-lora-stop': true } });
  const pooledDisc = createPooledDisclosure(initial.training, () => currentServices);
  // Pooled training needs the network; a page asking a Node server (?server=) trains on this computer only.
  const pooledSlot = createSlot();
  let pooledShown: boolean | null = null;
  const statusText = createText(undefined, p.status);
  const errorNotice = createNotice(p.error);
  const downloadsSlot = createSlot();
  const downloadsRef = { current: null as HTMLDivElement | null };

  const bodySlot = createSlot();
  setChildren(
    bodySlot,
    Stack({
      gap: 'md',
      children: [
        Text({ children: t.training.about }),
        Text({ variant: 'caption', children: t.training.limits }),
        samplesPicker.element,
        adapterField.element,
        versionField.element,
        checkpointSlot,
        consentToggle.element,
        Row({ gap: 'xs', children: [trainHereBtn.element, stopBtn.element] }),
        pooledSlot,
        statusText.element,
        errorNotice.element,
        downloadsSlot,
      ],
    }),
  );
  const element = Disclosure({ summary: t.training.title, data: { 'data-lora-panel': true }, children: bodySlot });

  const update = (next: { readonly training: TrainingView; readonly services: ImproveServices }): void => {
    currentServices = next.services;
    const tr = next.training;
    const np = trainingFieldProps(tr, () => currentServices, () => samplesPicker.open());
    samplesPicker.update({ ...np.samples, children: samplesBtn.element });
    samplesBtn.update(np.samplesBtn);
    adapterField.update(np.adapter);
    versionField.update(np.version);
    syncResumeToggle(checkpointSlot, resumeRef, tr, () => currentServices);
    consentToggle.update(np.consent);
    trainHereBtn.update(np.trainHere);
    pooledDisc.update(tr);
    const pooled = currentServices.peerNetwork !== false;
    if (pooled !== pooledShown) {
      pooledShown = pooled;
      setChildren(pooledSlot, pooled ? pooledDisc.element : null);
    }
    statusText.update(np.status);
    errorNotice.update(np.error);
    syncDownloadsSlot(downloadsSlot, downloadsRef, tr.downloads, () => currentServices);
  };

  update(initial);
  return { element, update };
}
