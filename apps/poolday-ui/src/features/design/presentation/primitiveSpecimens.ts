import { createSignal, createSlot, setChildren, type Scope } from '@reploid/poolday-dom';
import {
  ActionList,
  ApprovalDialog,
  Badge,
  BarButton,
  Button,
  Card,
  Chip,
  CodeBlock,
  Columns,
  ConversationLayout,
  createButton,
  createDialog,
  createDrawer,
  createField,
  createMultiChoice,
  createNavigator,
  createRangeField,
  createSheet,
  createSingleChoice,
  createTextArea,
  createToggle,
  createWorkspace,
  DataTable,
  DetailSheet,
  Disclosure,
  Divider,
  EmptyState,
  Facts,
  Field,
  FilePicker,
  Frame,
  Grow,
  ICON_NAMES,
  Icon,
  IconButton,
  InputGroup,
  List,
  ListItem,
  Log,
  Menu,
  MessageRow,
  MessageText,
  Notice,
  Page,
  PooldayRoot,
  Prism,
  Progress,
  Prose,
  Readout,
  Row,
  Section,
  SelectorButton,
  ShareBar,
  SingleChoice,
  Spinner,
  Stack,
  Stats,
  StatusDot,
  StatusLine,
  Surface,
  Swap,
  Text,
  TextArea,
  ThinkingDisclosure,
  ThreadItem,
  TokenSwatch,
  Toolbar,
  Transcript,
  VisuallyHidden,
  Wordmark,
  WorkspaceBar,
  WorkspaceHeader,
} from '@reploid/poolday-ui';

// Specimens use synthetic labels; every state a primitive has is shown side by side.

/** A confidence scale, as a study's judgment asks for it. */
function createRangeSpecimen(scope: Scope): HTMLElement {
  const value = createSignal(50);
  const field = createRangeField({
    label: 'Confidence',
    value: value.get(),
    min: 0,
    max: 100,
    step: 10,
    format: (current) => `${current}%`,
    onChange: (next) => value.set(next),
  });
  scope.onCleanup(
    value.subscribe((next) => {
      field.update({
        label: 'Confidence',
        value: next,
        min: 0,
        max: 100,
        step: 10,
        format: (current) => `${current}%`,
        onChange: (v) => value.set(v),
      });
    }),
  );
  return field.element;
}

function createChoiceSpecimen(scope: Scope): HTMLElement {
  const one = createSignal<'device' | 'desktop' | 'contributors'>('device');
  const mode = createSignal<'active' | 'archived'>('active');

  const computerOptions = [
    { value: 'device' as const, title: 'This device', status: 'Ready' },
    { value: 'desktop' as const, title: 'Your desktop', status: 'Offline', disabled: true, fix: { label: 'Connect', onPress: () => undefined } },
    { value: 'contributors' as const, title: 'Contributors', status: 'Finding computers…' },
  ];
  const modeOptions = [
    { value: 'active' as const, title: 'Active' },
    { value: 'archived' as const, title: 'Archived' },
  ];

  const computerChoice = createSingleChoice({
    label: 'Computer',
    value: one.get(),
    onChange: (v) => one.set(v),
    options: computerOptions,
  });
  const modeChoice = createSingleChoice({
    layout: 'segmented',
    label: 'Thread history',
    value: mode.get(),
    onChange: (v) => mode.set(v),
    options: modeOptions,
  });

  scope.onCleanup(one.subscribe((v) => computerChoice.update({ label: 'Computer', value: v, onChange: (n) => one.set(n), options: computerOptions })));
  scope.onCleanup(mode.subscribe((v) => modeChoice.update({ layout: 'segmented', label: 'Thread history', value: v, onChange: (n) => mode.set(n), options: modeOptions })));

  return Columns({
    children: [
      computerChoice.element,
      Stack({
        gap: 'sm',
        children: [
          modeChoice.element,
          SingleChoice({
            layout: 'segmented',
            label: 'Disabled',
            value: 'a',
            onChange: () => undefined,
            disabled: true,
            options: [
              { value: 'a', title: 'On' },
              { value: 'b', title: 'Off' },
            ],
          }),
        ],
      }),
    ],
  });
}

function createMultiSpecimen(scope: Scope): HTMLElement {
  type Opt = 'files' | 'connection' | 'training';
  const values = createSignal<Array<Opt>>(['connection']);
  const options = [
    { value: 'connection' as const, title: 'Connection', status: 'Answer while this page is open' },
    { value: 'files' as const, title: 'Model files', status: 'Others can download stored models' },
    { value: 'training' as const, title: 'Training rounds', status: 'Needs a reviewed setup', disabled: true },
  ];
  const multi = createMultiChoice<Opt>({ label: 'Share', values: values.get(), onChange: (v) => values.set(v), options });
  scope.onCleanup(values.subscribe((v) => multi.update({ label: 'Share', values: v, onChange: (n) => values.set(n), options })));
  return multi.element;
}

function createToggleSpecimen(scope: Scope): HTMLElement {
  const on = createSignal(true);
  const toggle = createToggle({
    title: 'Network answers',
    status: 'On',
    checked: on.get(),
    onChange: (v) => on.set(v),
    icon: 'peers',
  });
  scope.onCleanup(
    on.subscribe((v) =>
      toggle.update({ title: 'Network answers', status: v ? 'On' : 'Off', checked: v, onChange: (n) => on.set(n), icon: 'peers' }),
    ),
  );
  return List({
    children: [
      toggle.element,
      createToggle({ title: 'Disabled', status: 'Needs a paired desktop', checked: false, onChange: () => undefined, disabled: true }).element,
    ],
  });
}

function createFieldSpecimen(scope: Scope): HTMLElement {
  const name = createSignal('Research notes');
  const text = createSignal('');
  const nameField = createField({ label: 'Thread name', value: name.get(), onChange: (v) => name.set(v), hint: 'Up to 256 characters.' });
  const notesArea = createTextArea({ label: 'Notes', value: text.get(), onChange: (v) => text.set(v), placeholder: 'Message…' });

  scope.onCleanup(name.subscribe((v) => nameField.update({ label: 'Thread name', value: v, onChange: (n) => name.set(n), hint: 'Up to 256 characters.' })));
  scope.onCleanup(text.subscribe((v) => notesArea.update({ label: 'Notes', value: v, onChange: (n) => text.set(n), placeholder: 'Message…' })));

  return Columns({
    children: [
      nameField.element,
      Field({ label: 'Invite link', value: 'not-a-link', onChange: () => undefined, error: 'Paste the whole link.' }),
      notesArea.element,
      Field({ label: 'Disabled', value: 'Locked', onChange: () => undefined, disabled: true }),
    ],
  });
}

function createInputGroupSpecimen(scope: Scope): HTMLElement {
  const text = createSignal('');
  const area = createTextArea({ bare: true, rows: 1, label: 'Message', labelHidden: true, value: text.get(), onChange: (v) => text.set(v), placeholder: 'Idle' });
  scope.onCleanup(text.subscribe((v) => area.update({ bare: true, rows: 1, label: 'Message', labelHidden: true, value: v, onChange: (n) => text.set(n), placeholder: 'Idle' })));

  return Columns({
    children: [
      InputGroup({
        children: [
          area.element,
          Row({
            gap: 'xs',
            children: [
              IconButton({ label: 'Attach text files', icon: 'attach', onPress: () => undefined }),
              Grow(),
              IconButton({ variant: 'primary', label: 'Send', icon: 'send', onPress: () => undefined }),
            ],
          }),
        ],
      }),
      InputGroup({
        activity: 'executing',
        children: [
          TextArea({ bare: true, rows: 1, label: 'Message', labelHidden: true, value: '', onChange: () => undefined, placeholder: 'Executing' }),
          Row({
            gap: 'xs',
            children: [
              Grow(),
              IconButton({ variant: 'primary', label: 'Stop', icon: 'stop', onPress: () => undefined }),
            ],
          }),
        ],
      }),
    ],
  });
}

function createNavigatorSpecimen(scope: Scope): HTMLElement {
  const current = createSignal('threads');
  const items = [
    { id: 'threads', label: 'Threads' },
    { id: 'computers', label: 'Computers', children: [{ id: 'this-device', label: 'This device' }] },
    { id: 'settings', label: 'Settings' },
  ];
  const nav = createNavigator({ current: current.get(), onSelect: (id) => current.set(id), items });
  scope.onCleanup(current.subscribe((id) => nav.update({ current: id, onSelect: (next) => current.set(next), items })));
  return nav.element;
}

function createDialogSpecimen(scope: Scope, sheet: boolean): HTMLElement {
  const open = createSignal(false);
  const createShell = sheet ? createSheet : createDialog;
  const title = sheet ? 'Answer on' : 'Archive thread';
  const body = () => Text({ variant: 'small', children: sheet ? 'Rows arriving while it is open never move the footer.' : 'Archive this thread? Its history stays readable.' });
  const footer = () => [
    Button({ variant: 'quiet', label: 'Cancel', onPress: () => open.set(false) }),
    Button({ variant: 'primary', label: sheet ? 'Use this device' : 'Archive', onPress: () => open.set(false) }),
  ];

  const inlineShell = createShell(scope, {
    title,
    open: false,
    onClose: () => undefined,
    closeLabel: 'Close',
    presentation: 'inline',
    footer: footer(),
    footerStatus: sheet ? 'Not on this device yet.' : undefined,
    children: body(),
  });
  const modalShell = createShell(scope, {
    title,
    open: open.get(),
    onClose: () => open.set(false),
    closeLabel: 'Close',
    footer: footer(),
    children: body(),
  });

  scope.onCleanup(
    open.subscribe((isOpen) =>
      modalShell.update({ title, open: isOpen, onClose: () => open.set(false), closeLabel: 'Close', footer: footer(), children: body() }),
    ),
  );

  return Stack({
    gap: 'md',
    children: [
      inlineShell.element,
      Row({ children: Button({ label: sheet ? 'Open the sheet' : 'Open the dialog', hasPopup: 'dialog', onPress: () => open.set(true) }) }),
      modalShell.element,
    ],
  });
}

function createDrawerSpecimen(scope: Scope): HTMLElement {
  const open = createSignal(true);
  const btn = createButton({ label: 'Drawer open', pressed: true, onPress: () => open.set(true) });
  const drawer = createDrawer(scope, {
    side: 'end',
    title: 'Computers',
    open: open.get(),
    onClose: () => open.set(false),
    closeLabel: 'Close',
    children: Text({ variant: 'small', children: 'Escape or Close returns focus to what opened it.' }),
  });
  scope.onCleanup(
    open.subscribe((isOpen) => {
      btn.update({ label: isOpen ? 'Drawer open' : 'Open the drawer', pressed: isOpen, onPress: () => open.set(true) });
      drawer.update({
        side: 'end',
        title: 'Computers',
        open: isOpen,
        onClose: () => open.set(false),
        closeLabel: 'Close',
        children: Text({ variant: 'small', children: 'Escape or Close returns focus to what opened it.' }),
      });
    }),
  );
  return Stack({ gap: 'md', children: [Row({ children: btn.element }), drawer.element] });
}

function createWorkspaceSpecimen(scope: Scope): HTMLElement {
  const threads = createSignal(false);
  const buildBar = (isThreads: boolean) =>
    WorkspaceBar(
      {
        label: 'Workspace destinations',
        lead: [
          BarButton({ icon: 'chat', label: 'Chat', href: '#chat', current: !isThreads, onPress: () => threads.set(false) }),
          BarButton({ icon: 'peers', label: 'Computers', href: '#computers', current: isThreads, onPress: () => threads.set(true) }),
        ],
        children: BarButton({ icon: 'settings', label: 'Settings', href: '#settings', onPress: () => undefined }),
      },
      scope,
    );
  const drawer = createDrawer(scope, {
    side: 'start',
    title: 'Threads',
    open: threads.get(),
    onClose: () => threads.set(false),
    closeLabel: 'Close',
    children: Text({ variant: 'small', children: 'The pane sits beside the conversation.' }),
  });
  const mainLayout = ConversationLayout({
    transcript: Transcript({ label: 'Messages', conversation: null, children: null }, scope),
    composer: Text({ variant: 'small', muted: true, children: 'The composer sits here.' }),
  });
  const ws = createWorkspace(scope, { bar: buildBar(threads.get()), start: drawer.element, children: mainLayout });
  scope.onCleanup(
    threads.subscribe((isThreads) => {
      drawer.update({
        side: 'start',
        title: 'Threads',
        open: isThreads,
        onClose: () => threads.set(false),
        closeLabel: 'Close',
        children: Text({ variant: 'small', children: 'The pane sits beside the conversation.' }),
      });
      ws.update({ bar: buildBar(isThreads), start: drawer.element, children: mainLayout });
    }),
  );
  return ws.element;
}

const CONVERSATION_SPECIMENS: Record<string, (scope: Scope) => HTMLElement> = {
  StatusDot: () =>
    Row({
      gap: 'md',
      children: [
        Row({ gap: 'xs', children: [StatusDot({ state: 'ready' }), Text({ as: 'span', variant: 'small', children: 'Ready' })] }),
        Row({ gap: 'xs', children: [StatusDot({ state: 'waiting' }), Text({ as: 'span', variant: 'small', children: 'Finding computers' })] }),
        Row({ gap: 'xs', children: [StatusDot({ state: 'unavailable' }), Text({ as: 'span', variant: 'small', children: 'Unavailable' })] }),
      ],
    }),
  ThinkingDisclosure: () =>
    Stack({
      gap: 'sm',
      children: [
        ThinkingDisclosure({
          summary: 'Thought for 4s',
          streaming: false,
          text: 'The question asks for three films known for their scores.\nInterstellar and La La Land are strong choices.',
        }),
        ThinkingDisclosure({
          summary: 'Show thinking',
          streaming: false,
          text: 'No phase timing was observed for this answer.',
        }),
      ],
    }),
  Readout: () =>
    Readout({
      items: [
        { icon: 'privacy', text: 'Readable by This device', title: 'Readable by This device. Checked here: content stayed on this device.' },
        { icon: 'activity', text: '41.2 tok/s', title: 'Generation average including prompt processing; excludes queue and model loading' },
        { icon: 'tokens', text: '128 tokens', title: '128 generated tokens' },
        { icon: 'clock', text: '3.1 s', title: 'Generation time including prompt processing' },
      ],
    }),
  Toolbar: () =>
    Toolbar({
      label: 'Composer controls',
      children: [
        IconButton({ label: 'Attach text files', icon: 'attach', onPress: () => undefined }),
        Button({ variant: 'quiet', icon: 'privacy', label: 'Your devices', onPress: () => undefined }),
        IconButton({ variant: 'primary', label: 'Send', icon: 'send', onPress: () => undefined }),
      ],
    }),
  SelectorButton: () =>
    Stack({
      gap: 'sm',
      children: [
        SelectorButton({ label: 'Answer on This device · Qwen 3.5 2B, Ready', status: 'ready', parts: [{ text: 'This device' }, { text: 'Qwen 3.5 2B' }], onPress: () => undefined }),
        SelectorButton({ label: 'Answer on, Finding computers', status: 'waiting', parts: [{ text: 'Finding computers…' }], onPress: () => undefined }),
      ],
    }),
  Menu: (scope) =>
    Row({
      children: Menu({ label: 'Actions for Ocean tides', items: [{ label: 'Rename', onPress: () => undefined }, { label: 'Archive', onPress: () => undefined }] }, scope),
    }),
  MessageText: () => MessageText({ label: 'Your message', children: 'Explain ocean tides in two sentences.' }),
  MessageRow: (scope) =>
    Stack({
      gap: 'lg',
      children: [
        MessageRow({ role: 'user', children: MessageText({ label: 'Your message', children: 'Explain ocean tides in two sentences.' }) }),
        MessageRow({
          role: 'assistant',
          footer: Text({ as: 'span', variant: 'caption', children: 'This device · 3.1 s' }),
          children: Prose({ markdown: "The Moon's gravity pulls the oceans into a bulge, and the Earth turns beneath it." }, scope),
        }),
        MessageRow({ role: 'assistant', author: 'Thinking…' }),
      ],
    }),
  Transcript: (scope) =>
    Transcript({
      label: 'Messages',
      conversation: 'specimen',
      children: [
        MessageRow({ role: 'user', children: MessageText({ label: 'Your message', children: 'What makes a good night sky for stargazing?' }) }),
        MessageRow({ role: 'assistant', children: Prose({ markdown: 'Dark, dry and steady air, far from city lights, with the Moon below the horizon.' }, scope) }),
      ],
    }, scope),
  ConversationLayout: (scope) =>
    ConversationLayout({
      transcript: Transcript({
        label: 'Messages',
        conversation: 'layout',
        children: MessageRow({ role: 'assistant', children: Prose({ markdown: 'The transcript fills the column and scrolls.' }, scope) }),
      }, scope),
      notices: Notice({ children: 'Notices sit under the transcript.' }),
      composer: InputGroup({ children: Text({ variant: 'small', muted: true, children: 'The composer stays at the bottom.' }) }),
    }),
  ThreadItem: (scope) =>
    Stack({
      gap: 'sm',
      children: [
        ThreadItem({
          title: 'Ocean tides',
          digest: 'Complete',
          monogram: 'O',
          time: '2m',
          current: true,
          label: 'Ocean tides: Complete',
          onPress: () => undefined,
          menu: Menu({ label: 'Actions for Ocean tides', items: [{ label: 'Rename', onPress: () => undefined }] }, scope),
        }),
        ThreadItem({ title: 'Night sky', digest: 'Generating', monogram: 'N', time: 'now', mark: 'working', activity: 'executing', label: 'Night sky: Generating', onPress: () => undefined }),
        ThreadItem({ title: 'Trip plan', digest: 'New answer', monogram: 'T', time: '1h', mark: 'unread', label: 'Trip plan: New answer', onPress: () => undefined }),
        ThreadItem({ title: 'Recipe', digest: 'Interrupted', monogram: 'R', time: '1d', mark: 'attention', label: 'Recipe: Interrupted', onPress: () => undefined }),
      ],
    }),
  BarButton: () =>
    Row({
      children: [
        BarButton({ icon: 'threads', label: 'Threads', href: '#threads', current: true, onPress: () => undefined }),
        BarButton({ icon: 'peers', label: 'Computers', href: '#computers', onPress: () => undefined }),
      ],
    }),
  WorkspaceBar: (scope) =>
    WorkspaceBar(
      {
        label: 'Workspace destinations',
        lead: [
          BarButton({ icon: 'chat', label: 'Chat', href: '#chat', current: true, onPress: () => undefined }),
          BarButton({ icon: 'peers', label: 'Computers', href: '#computers', onPress: () => undefined }),
        ],
        children: BarButton({ icon: 'settings', label: 'Settings', href: '#settings', onPress: () => undefined }),
      },
      scope,
    ),
  WorkspaceHeader: () =>
    WorkspaceHeader({
      label: 'Workspace',
      start: [IconButton({ label: 'Menu', icon: 'menu', onPress: () => undefined }), IconButton({ label: 'Chat', icon: 'back', onPress: () => undefined })],
      end: IconButton({ label: 'New thread', icon: 'compose', onPress: () => undefined }),
    }),
  Drawer: createDrawerSpecimen,
  Workspace: createWorkspaceSpecimen,
};

const CORE_SPECIMENS: Record<string, (scope: Scope) => HTMLElement> = {
  PooldayRoot: () =>
    Columns({
      children: [
        PooldayRoot({ theme: 'dark', children: Surface({ variant: 'card', children: Text({ children: 'Dark' }) }) }),
        PooldayRoot({ theme: 'light', children: Surface({ variant: 'card', children: Text({ children: 'Light' }) }) }),
      ],
    }),
  Text: () =>
    Stack({
      gap: 'sm',
      children: [
        Text({ variant: 'title', children: 'Title' }),
        Text({ variant: 'heading', children: 'Heading' }),
        Text({ variant: 'subheading', children: 'Subheading' }),
        Text({ children: 'Body text reads at the base size with a reading line height.' }),
        Text({ variant: 'small', children: 'Small' }),
        Text({ variant: 'caption', muted: true, children: 'Caption, muted' }),
        Text({ variant: 'label', children: 'Label' }),
        Text({ variant: 'small', mono: true, children: 'sha256:9f2c…41ab' }),
      ],
    }),
  Prose: (scope) =>
    Prose(
      {
        markdown: 'WebGPU gives the page **direct access** to the GPU, so a model runs where the page runs [1].\n\n- No server\n- `navigator.gpu` for compute\n\n```\nconst adapter = await navigator.gpu.requestAdapter();\n```',
        sources: new Map([['1', 'primitive-Prose']]),
      },
      scope,
    ),
  Wordmark: () => Wordmark(),
  Prism: (scope) => Prism({}, scope),
  VisuallyHidden: () => Text({ variant: 'small', children: ['Visible text', VisuallyHidden({ children: ', with words only a screen reader hears' })] }),
  Facts: () => Facts({ items: [['Answered on', 'This device'], ['Model', 'Qwen 3.5 2B'], ['Time', '1.4 s']] }),
  Stats: () => Stats({ label: 'Recorded output tokens', items: [['Tokens supplied', '12,480'], ['Tokens consumed', '3,072']] }),
  Icon: () => Row({ gap: 'md', children: ICON_NAMES.map((name) => Icon({ name })) }),
  Badge: () =>
    Row({
      children: [
        Badge({ children: 'Neutral' }),
        Badge({ tone: 'ready', children: 'Ready' }),
        Badge({ tone: 'pending', children: 'Pending' }),
        Badge({ tone: 'unavailable', children: 'Offline' }),
        Badge({ tone: 'error', children: 'Failed' }),
      ],
    }),
  StatusLine: () =>
    Stack({
      gap: 'xs',
      children: [
        StatusLine({ children: 'Finding computers…' }),
        StatusLine({}),
        Text({ variant: 'caption', muted: true, children: 'The empty line above keeps its height.' }),
      ],
    }),
  Spinner: () => Spinner({ label: 'Loading' }),
  Progress: () => Stack({ gap: 'sm', children: [Progress({ label: 'Download', value: 0.4 }), Progress({ label: 'Preparing' })] }),
  Divider: () => Stack({ gap: 'sm', children: [Text({ variant: 'small', children: 'Above' }), Divider(), Text({ variant: 'small', children: 'Below' })] }),
  Stack: () => Row({ gap: 'lg', children: (['xs', 'sm', 'md', 'lg'] as const).map((gap) => Stack({ gap, children: [Badge({ children: gap }), Badge({ children: gap })] })) }),
  Row: () =>
    Stack({
      gap: 'sm',
      children: [
        Row({ justify: 'start', children: [Badge({ children: 'Start' }), Badge({ children: 'Start' })] }),
        Row({ justify: 'between', children: [Badge({ children: 'Between' }), Badge({ children: 'Between' })] }),
        Row({ justify: 'end', children: Badge({ children: 'End' }) }),
      ],
    }),
  Columns: () =>
    Columns({
      children: [
        Surface({ variant: 'well', children: Text({ variant: 'small', children: 'One' }) }),
        Surface({ variant: 'well', children: Text({ variant: 'small', children: 'Two' }) }),
        Surface({ variant: 'well', children: Text({ variant: 'small', children: 'Three' }) }),
      ],
    }),
  Grow: () =>
    Row({
      children: [
        Badge({ children: 'Fixed' }),
        Grow({ children: Surface({ variant: 'well', children: Text({ variant: 'small', children: 'Grows' }) }) }),
        Badge({ children: 'Fixed' }),
      ],
    }),
  Log: () => Log({ label: 'Messages', children: [Text({ variant: 'small', children: 'First message' }), Text({ variant: 'small', children: 'Second message' })] }),
  Surface: () =>
    Columns({
      children: [
        Surface({ variant: 'raised', children: Text({ variant: 'small', children: 'Raised' }) }),
        Surface({ variant: 'card', children: Text({ variant: 'small', children: 'Card' }) }),
        Surface({ variant: 'well', children: Text({ variant: 'small', children: 'Well' }) }),
      ],
    }),
  Card: () =>
    Card({
      title: 'Your desktop',
      status: 'Ready · Qwen 3.5 27B',
      actions: Button({ variant: 'quiet', label: 'Disconnect', onPress: () => undefined }),
      children: Text({ variant: 'small', children: 'Answers only you while it is online.' }),
    }),
  Frame: () => Frame({ width: 'narrow', label: 'Narrow frame', children: Text({ variant: 'small', children: 'Phone width' }) }),
};

const CONTROL_SPECIMENS: Record<string, (scope: Scope) => HTMLElement> = {
  Button: () =>
    Stack({
      gap: 'sm',
      children: [
        Row({
          children: [
            Button({ variant: 'primary', label: 'Primary', onPress: () => undefined }),
            Button({ label: 'Secondary', onPress: () => undefined }),
            Button({ variant: 'quiet', label: 'Quiet', onPress: () => undefined }),
            Button({ variant: 'quiet', icon: 'plus', label: 'With icon', onPress: () => undefined }),
          ],
        }),
        Row({
          children: [
            Button({ variant: 'primary', label: 'Disabled' }),
            Button({ label: 'Saving', pending: true, pendingLabel: 'Saving…', onPress: () => undefined }),
            Button({ variant: 'quiet', label: 'Pressed', pressed: true, onPress: () => undefined }),
            Button({ variant: 'quiet', label: 'Destination', href: '#primitive-Button' }),
          ],
        }),
      ],
    }),
  IconButton: () =>
    Row({
      children: [
        IconButton({ label: 'Close', icon: 'close', onPress: () => undefined }),
        IconButton({ variant: 'secondary', label: 'Copy', icon: 'copy', onPress: () => undefined }),
        IconButton({ variant: 'primary', label: 'Send', icon: 'send', onPress: () => undefined }),
        IconButton({ variant: 'primary', label: 'Send (disabled)', icon: 'send' }),
      ],
    }),
  ActionList: () =>
    ActionList({
      actions: [
        { id: 'open', label: 'Open Computers', href: '#computers', primary: true },
        { id: 'retry', label: 'Try again' },
      ],
      onAction: () => undefined,
    }) as HTMLElement,
  Chip: () => Row({ children: Chip({ label: 'Explain WebGPU in two sentences', onPress: () => undefined }) }),
  Field: createFieldSpecimen,
  TextArea: createFieldSpecimen,
  InputGroup: createInputGroupSpecimen,
  Toggle: createToggleSpecimen,
  SingleChoice: createChoiceSpecimen,
  MultiChoice: createMultiSpecimen,
  ListItem: () =>
    List({
      children: [
        ListItem({ icon: 'device', title: 'Action', status: 'Runs a command', onPress: () => undefined }),
        ListItem({ icon: 'settings', title: 'Destination', status: 'Opens another screen', href: '#primitive-ListItem' }),
        ListItem({ icon: 'threads', title: 'Current', status: 'The one selected row', current: true, onPress: () => undefined }),
        ListItem({ icon: 'model', title: 'Static', status: 'Shows a fact', trailing: Badge({ tone: 'ready', children: 'Ready' }) }),
        ListItem({ icon: 'clock', title: 'Disabled', status: 'Waiting for a paired desktop', disabled: true, onPress: () => undefined }),
      ],
    }),
  List: () => List({ children: [ListItem({ title: 'First', status: 'Rows share one grid' }), ListItem({ title: 'Second', status: '' })] }),
  Section: () => Section({ title: 'Computer', note: 'The answering computer can read your prompt.', children: List({ children: ListItem({ title: 'This device', status: 'Ready' }) }) }),
  Disclosure: () =>
    Stack({
      gap: 'sm',
      children: [
        Disclosure({ summary: 'Model details', children: Text({ variant: 'small', muted: true, children: '2.1 GB · Q4K · 32K context' }) }),
        List({ children: Disclosure({ quiet: true, summary: 'Receipt', status: 'This device · 1.4 s', children: Facts({ items: [['Answered on', 'This device']] }) }) }),
      ],
    }),
  Notice: () =>
    Stack({
      gap: 'sm',
      children: [
        Notice({ children: 'Reset to this device. Send a new message to use updated settings.' }),
        Notice({ tone: 'pending', children: 'Finding computers…' }),
        Notice({ tone: 'error', action: Button({ variant: 'quiet', label: 'Retry', onPress: () => undefined }), children: 'The contributor disconnected before answering.' }),
      ],
    }),
  Navigator: createNavigatorSpecimen,
  SidebarLayout: () => Text({ variant: 'small', muted: true, children: 'This page is a SidebarLayout: the navigator on the left, or the bar above on narrow screens.' }),
  Dialog: (scope) => createDialogSpecimen(scope, false),
  Sheet: (scope) => createDialogSpecimen(scope, true),
  CodeBlock: () => CodeBlock({ children: '{\n  "kind": "permission",\n  "recipient": "peer:a1b2"\n}' }),
  ShareBar: () => ShareBar({ label: 'Recorded step time share: This device 62%, Desktop 38%', shares: [0.62, 0.38] }),
  DataTable: () =>
    DataTable({
      label: 'Study results',
      columns: ['Task', 'Condition', 'Your choice', 'Actual'],
      rows: [
        ['Arithmetic', 'imitation', 'A', 'A'],
        ['Summary', 'same-model', 'same', 'same'],
      ],
    }),
  RangeField: createRangeSpecimen,
  FilePicker: () =>
    FilePicker({
      label: 'Data export file',
      accept: '.json',
      onFiles: () => undefined,
      children: (open) => Button({ icon: 'upload', label: 'Import data', onPress: open }),
    }),
  DetailSheet: (scope) =>
    List({
      children: DetailSheet({
        title: 'Manual pairing',
        status: 'Enter host ID and code',
        closeLabel: 'Close',
        children: Stack({
          gap: 'sm',
          children: [
            Field({ label: 'Host ID', value: '', onChange: () => undefined, placeholder: 'peer:…' }),
            Field({ label: 'Code', value: '', onChange: () => undefined }),
          ],
        }),
      }, scope),
    }),
  Swap: () =>
    Swap<'short' | 'long'>({
      shown: 'short',
      options: {
        short: Text({ variant: 'small', children: 'Short' }),
        long: Text({ variant: 'small', children: 'A longer alternative that decides how much room both take.' }),
      },
    }),
  Page: () => Page({ title: 'Settings', children: Section({ title: 'Storage', children: List({ children: ListItem({ title: 'Example model', status: '2 GB' }) }) }) }),
  ApprovalDialog: (scope) =>
    ApprovalDialog({
      presentation: 'inline',
      title: 'Review download',
      open: true,
      onCancel: () => undefined,
      closeLabel: 'Close',
      cancelLabel: 'Cancel',
      confirmLabel: 'Download',
      onConfirm: () => undefined,
      status: '2 GB',
      children: Text({ children: 'Example model' }),
    }, scope),
  EmptyState: () =>
    EmptyState({
      title: 'No guest invites yet',
      description: 'Create a bounded link so someone else can ask your computers a few questions.',
      action: Button({ variant: 'primary', label: 'Create link', onPress: () => undefined }),
    }),
  TokenSwatch: () =>
    Row({
      gap: 'md',
      children: [
        TokenSwatch({ name: '--pool-color-ink', kind: 'color' }),
        TokenSwatch({ name: '--pool-surface-primary', kind: 'image' }),
        TokenSwatch({ name: '--pool-shadow-raised', kind: 'shadow' }),
        TokenSwatch({ name: '--pool-radius-panel', kind: 'radius' }),
        TokenSwatch({ name: '--pool-text-lg', kind: 'text' }),
      ],
    }),
};

const SPECIMENS: Record<string, (scope: Scope) => HTMLElement> = {
  ...CONVERSATION_SPECIMENS,
  ...CORE_SPECIMENS,
  ...CONTROL_SPECIMENS,
};

/** Creates an updatable specimen container for a named Poolday primitive. */
export function createPrimitiveSpecimen(scope: Scope, props: { readonly name: string }) {
  const slot = createSlot();
  let childScope: Scope | null = null;

  const update = (next: { readonly name: string }): void => {
    childScope?.dispose();
    childScope = null;
    const render = SPECIMENS[next.name];
    if (!render) {
      setChildren(slot, null);
      return;
    }
    childScope = scope.child();
    setChildren(slot, render(childScope));
  };

  update(props);
  return { element: slot, update };
}

/** The live specimen of one primitive, or an empty slot for a component this page does not know yet. */
export function PrimitiveSpecimen(props: { readonly name: string }, scope: Scope): HTMLElement {
  const render = SPECIMENS[props.name];
  return render ? render(scope) : createSlot();
}
