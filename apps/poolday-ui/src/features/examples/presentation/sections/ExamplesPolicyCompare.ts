import { createSlot, nextId, setChildren, type DomChild, type Scope } from '@reploid/poolday-dom';
import {
  Badge,
  Button,
  Card,
  Columns,
  FilePicker,
  Notice,
  Row,
  Stack,
  Surface,
  Text,
  createBadge,
  createButton,
  createCodeBlock,
  createField,
  createText,
  createTextArea,
  createToggle,
} from '@reploid/poolday-ui';
import {
  POLICY_PRESETS,
  buildPeerDisclosurePayload,
  createPolicyComparisonEngine,
  splitPolicyPassages,
  type PolicyComparisonResult,
  type PolicyPresetId,
  type PolicyVersionId,
} from '../../domain/policyCompare';
import { examples as t } from '../../../../l10n/examples';

type Props = {
  readonly readFileText?: (file: File) => Promise<string>;
};

function toneForStatus(status: PolicyComparisonResult['status']) {
  if (status === 'agree') return 'ready' as const;
  if (status === 'disagree') return 'error' as const;
  if (status === 'single_version') return 'pending' as const;
  return 'unavailable' as const;
}

function renderVersionPassages(
  text: string,
  versionId: PolicyVersionId,
  citedIds: ReadonlySet<string>,
  activeCitationId: string | null,
  passageHandles: Map<string, ReturnType<typeof createText>>,
): DomChild {
  const passages = splitPolicyPassages(text, versionId);
  if (passages.length === 0) {
    return Text({ variant: 'caption', muted: true, children: t.policy.emptyPane });
  }
  const nodes: DomChild[] = [];
  let cursor = 0;
  for (const passage of passages) {
    if (passage.start > cursor) nodes.push(text.slice(cursor, passage.start));
    const isCited = citedIds.has(passage.id);
    if (isCited) {
      const handle = createText(undefined, {
        as: 'mark',
        variant: 'small',
        cited: true,
        ariaCurrent: activeCitationId === passage.id,
        id: `policy-${passage.id}`,
        data: {
          'data-policy-passage-id': passage.id,
          'data-policy-cited': 'true',
        },
        children: passage.text,
      });
      passageHandles.set(passage.id, handle);
      nodes.push(handle.element);
    } else {
      const handle = createText(undefined, {
        as: 'span',
        variant: 'small',
        id: `policy-${passage.id}`,
        data: { 'data-policy-passage-id': passage.id },
        children: passage.text,
      });
      passageHandles.set(passage.id, handle);
      nodes.push(handle.element);
    }
    cursor = passage.end;
  }
  if (cursor < text.length) nodes.push(text.slice(cursor));
  return Text({
    variant: 'small',
    data: { 'data-policy-rendered-text': versionId },
    children: nodes,
  });
}

/**
 * On-device two-version policy QA and clickable passage-highlight viewer, with explicit
 * pre-send disclosure whenever a user optionally toggles asking a remote mesh peer.
 */
export function createPolicyCompare(_scope: Scope, props: Props = {}) {
  const initialPreset = POLICY_PRESETS[0]!;
  let v1Text = initialPreset.v1Text;
  let v2Text = initialPreset.v2Text;
  let question = initialPreset.question;
  let result: PolicyComparisonResult | null = null;
  let activeCitationId: string | null = null;
  let peerMode = false;
  let peerConsent = false;
  let peerConfirmed = false;
  let statusMessage: string = t.policy.readyStatus;

  const engine = createPolicyComparisonEngine();
  const headingId = nextId('policy-compare');
  const passageHandles = new Map<string, ReturnType<typeof createText>>();

  const statusLine = createStatusLineFromText(statusMessage);
  const v1Slot = createSlot();
  const v2Slot = createSlot();
  const answerSlot = createSlot();
  const peerSlot = createSlot();

  const v1Area = createTextArea({
    label: t.policy.v1Label,
    rows: 6,
    maxLength: 24000,
    value: v1Text,
    onChange: (value) => {
      v1Text = value;
      result = null;
      activeCitationId = null;
      renderAll();
    },
    data: { 'data-policy-input': 'v1' },
  });

  const v2Area = createTextArea({
    label: t.policy.v2Label,
    rows: 6,
    maxLength: 24000,
    value: v2Text,
    onChange: (value) => {
      v2Text = value;
      result = null;
      activeCitationId = null;
      renderAll();
    },
    data: { 'data-policy-input': 'v2' },
  });

  const questionField = createField({
    label: t.policy.questionLabel,
    value: question,
    maxLength: 512,
    autoComplete: 'off',
    onChange: (value) => {
      question = value;
    },
    data: { 'data-policy-question': true },
  });

  const loadFile = async (file: File | undefined, versionId: PolicyVersionId) => {
    if (!file) return;
    const text = props.readFileText ? await props.readFileText(file) : await file.text();
    if (versionId === 'v1') {
      v1Text = text;
      v1Area.update({ label: t.policy.v1Label, rows: 6, maxLength: 24000, value: v1Text, onChange: (val) => { v1Text = val; result = null; activeCitationId = null; renderAll(); }, data: { 'data-policy-input': 'v1' } });
    } else {
      v2Text = text;
      v2Area.update({ label: t.policy.v2Label, rows: 6, maxLength: 24000, value: v2Text, onChange: (val) => { v2Text = val; result = null; activeCitationId = null; renderAll(); }, data: { 'data-policy-input': 'v2' } });
    }
    result = null;
    activeCitationId = null;
    statusMessage = `${t.policy.loadedPrefix} ${file.name}`;
    renderAll();
  };

  const v1Picker = FilePicker({
    label: t.policy.v1File,
    accept: '.txt,.md',
    onFiles: (files) => {
      void loadFile(files[0], 'v1');
    },
    data: { 'data-policy-file': 'v1' },
    children: Button({ label: t.policy.chooseFile }),
  });

  const v2Picker = FilePicker({
    label: t.policy.v2File,
    accept: '.txt,.md',
    onFiles: (files) => {
      void loadFile(files[0], 'v2');
    },
    data: { 'data-policy-file': 'v2' },
    children: Button({ label: t.policy.chooseFile }),
  });

  const runComparison = async () => {
    const trimmed = question.trim();
    if (!trimmed) {
      statusMessage = t.policy.enterQuestion;
      renderAll();
      return;
    }
    peerConfirmed = false;
    result = await engine.compare({
      v1Text,
      v2Text,
      question: trimmed,
      v1Label: t.policy.v1Label,
      v2Label: t.policy.v2Label,
    });
    activeCitationId = result.citations[0]?.id ?? null;
    statusMessage = `${result.statusLabel} (${result.elapsedMs} ms, on device)`;
    renderAll();
  };

  const applyPreset = (presetId: PolicyPresetId) => {
    const preset = POLICY_PRESETS.find((item) => item.id === presetId);
    if (!preset) return;
    v1Text = preset.v1Text;
    v2Text = preset.v2Text;
    question = preset.question;
    result = null;
    activeCitationId = null;
    peerConfirmed = false;
    statusMessage = `${t.policy.presetLoaded}: ${preset.label}`;
    v1Area.update({ label: t.policy.v1Label, rows: 6, maxLength: 24000, value: v1Text, onChange: (val) => { v1Text = val; result = null; activeCitationId = null; renderAll(); }, data: { 'data-policy-input': 'v1' } });
    v2Area.update({ label: t.policy.v2Label, rows: 6, maxLength: 24000, value: v2Text, onChange: (val) => { v2Text = val; result = null; activeCitationId = null; renderAll(); }, data: { 'data-policy-input': 'v2' } });
    questionField.update({ label: t.policy.questionLabel, value: question, maxLength: 512, autoComplete: 'off', onChange: (val) => { question = val; }, data: { 'data-policy-question': true } });
    renderAll();
  };

  const submitBtn = createButton({
    variant: 'primary',
    label: t.policy.submit,
    onPress: () => {
      void runComparison();
    },
    data: { 'data-policy-submit': true },
  });

  const peerToggle = createToggle({
    title: t.policy.peerToggle,
    checked: peerMode,
    onChange: (checked) => {
      peerMode = checked;
      peerConsent = false;
      peerConfirmed = false;
      renderAll();
    },
    controlData: { 'data-policy-peer-toggle': true },
  });

  const focusCitation = (citationId: string) => {
    activeCitationId = citationId;
    for (const [id, handle] of passageHandles.entries()) {
      const passage = (result?.citations ?? []).find((cite) => cite.id === id);
      if (!passage) continue;
      handle.update({
        as: 'mark',
        variant: 'small',
        cited: true,
        ariaCurrent: id === activeCitationId,
        id: `policy-${passage.id}`,
        data: {
          'data-policy-passage-id': passage.id,
          'data-policy-cited': 'true',
        },
        children: passage.text,
      });
    }
    const target = passageHandles.get(citationId);
    const node = target?.element as { scrollIntoView?: (options: { block: string; behavior?: string }) => void } | undefined;
    node?.scrollIntoView?.({ block: 'center' });
    renderAnswer();
  };

  const renderPassages = () => {
    passageHandles.clear();
    const citedIds = new Set((result?.citations ?? []).map((cite) => cite.id));
    setChildren(
      v1Slot,
      Surface({
        variant: 'well',
        data: { 'data-policy-pane': 'v1' },
        children: renderVersionPassages(v1Text, 'v1', citedIds, activeCitationId, passageHandles),
      }),
    );
    setChildren(
      v2Slot,
      Surface({
        variant: 'well',
        data: { 'data-policy-pane': 'v2' },
        children: renderVersionPassages(v2Text, 'v2', citedIds, activeCitationId, passageHandles),
      }),
    );
  };

  const renderAnswer = () => {
    if (!result) {
      setChildren(answerSlot, null);
      return;
    }
    const statusBadge = createBadge({
      tone: toneForStatus(result.status),
      data: { 'data-policy-status': result.status },
      children: result.statusLabel,
    });
    const citeControls = result.citations.map((cite) =>
      Button({
        variant: activeCitationId === cite.id ? 'primary' : 'quiet',
        label: `${cite.versionLabel}: "${cite.text}"`,
        onPress: () => focusCitation(cite.id),
        data: { 'data-policy-cite': cite.id },
      }),
    );
    const bodyChildren: DomChild[] = [
      Row({ gap: 'sm', children: [statusBadge.element] }),
      Text({ data: { 'data-policy-answer-text': true }, children: result.answer }),
    ];
    if (citeControls.length > 0) {
      bodyChildren.push(
        Stack({
          gap: 'xs',
          data: { 'data-policy-citations': true },
          children: [
            Text({ variant: 'caption', muted: true, children: t.policy.citationsHint }),
            ...citeControls,
          ],
        }),
      );
    } else if (result.abstained) {
      bodyChildren.push(
        Notice({
          tone: 'unavailable',
          data: { 'data-policy-abstain': true },
          children: t.policy.abstainNotice,
        }),
      );
    }
    setChildren(
      answerSlot,
      Card({
        title: t.policy.answerHeading,
        data: { 'data-policy-answer-card': true },
        children: Stack({ gap: 'sm', children: bodyChildren }),
      }),
    );
  };

  const renderPeerDisclosure = () => {
    if (!peerMode) {
      setChildren(peerSlot, null);
      return;
    }
    const payload = buildPeerDisclosurePayload({
      peerLabel: t.policy.defaultPeerLabel,
      peerId: 'selected-mesh-peer',
      question,
      v1Text,
      v2Text,
      citations: result?.citations ?? [],
      scope: 'passages',
    });
    const payloadBlock = createCodeBlock({ children: payload.text });
    const consentToggle = createToggle({
      title: t.policy.peerConfirmCheckbox,
      checked: peerConsent,
      onChange: (checked) => {
        peerConsent = checked;
        peerConfirmed = false;
        renderPeerDisclosure();
      },
      controlData: { 'data-policy-peer-confirm': true },
    });
    const dispatchBtn = Button({
      variant: 'primary',
      label: peerConfirmed ? t.policy.peerPrepared : t.policy.peerPrepareSend,
      disabled: !peerConsent,
      onPress: peerConsent
        ? () => {
            peerConfirmed = true;
            statusMessage = `${t.policy.peerPrepared}: ${payload.byteLength} B reviewed`;
            statusLine.update({ data: { 'data-policy-status-line': true }, children: statusMessage });
            renderPeerDisclosure();
          }
        : undefined,
      data: { 'data-policy-peer-send': true },
    });
    setChildren(
      peerSlot,
      Card({
        title: t.policy.peerDisclosureTitle,
        status: payload.warning,
        data: { 'data-policy-peer-disclosure': true },
        children: Stack({
          gap: 'sm',
          children: [
            Row({
              gap: 'sm',
              children: [
                Badge({ tone: 'pending', children: `${payload.byteLength} bytes` }),
                Text({ variant: 'caption', muted: true, children: `${t.policy.peerRecipient}: ${payload.peerLabel}` }),
              ],
            }),
            payloadBlock.element,
            consentToggle.element,
            Row({ gap: 'sm', children: [dispatchBtn] }),
          ],
        }),
      }),
    );
  };

  const renderAll = () => {
    statusLine.update({ data: { 'data-policy-status-line': true }, children: statusMessage });
    renderPassages();
    renderAnswer();
    renderPeerDisclosure();
  };

  renderAll();

  const element = Surface({
    as: 'section',
    labelledBy: headingId,
    data: { 'data-policy-compare': true },
    children: Stack({
      gap: 'md',
      children: [
        Text({ variant: 'heading', as: 'h2', id: headingId, children: t.policy.heading }),
        Text({ variant: 'caption', children: t.policy.intro }),
        Row({
          gap: 'xs',
          children: POLICY_PRESETS.map((preset) =>
            Button({
              variant: 'quiet',
              label: preset.label,
              onPress: () => applyPreset(preset.id),
              data: { 'data-policy-preset': preset.id },
            }),
          ),
        }),
        Columns({
          gap: 'md',
          children: [
            Card({
              title: t.policy.v1Label,
              data: { 'data-policy-card': 'v1' },
              children: Stack({ gap: 'sm', children: [v1Picker, v1Area.element, v1Slot] }),
            }),
            Card({
              title: t.policy.v2Label,
              data: { 'data-policy-card': 'v2' },
              children: Stack({ gap: 'sm', children: [v2Picker, v2Area.element, v2Slot] }),
            }),
          ],
        }),
        questionField.element,
        Row({ gap: 'sm', children: [submitBtn.element, statusLine.element] }),
        answerSlot,
        peerToggle.element,
        peerSlot,
      ],
    }),
  });

  return {
    element,
    update: (_next: Props) => {
      renderAll();
    },
  };
}

function createStatusLineFromText(initial: string) {
  return createText(undefined, { variant: 'caption', muted: true, data: { 'data-policy-status-line': true }, children: initial });
}
