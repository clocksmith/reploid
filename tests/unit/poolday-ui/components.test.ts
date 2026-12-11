// @vitest-environment happy-dom
// Interaction and accessibility of each @reploid/poolday-ui primitive: roles, names, keyboard
// operation, disabled and selected states, and the primitive classes each one renders.
import { cleanup, fireEvent, render, screen, waitFor, within } from '@reploid/poolday-dom/testing';
import { createScope, type Scope } from '@reploid/poolday-dom';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Badge,
  BarButton,
  Button,
  Card,
  Chip,
  CodeBlock,
  Columns,
  ConversationLayout,
  DataTable,
  DetailSheet,
  Dialog,
  Disclosure,
  Divider,
  EmptyState,
  Facts,
  Field,
  FilePicker,
  Frame,
  Grow,
  Icon,
  IconButton,
  InputGroup,
  List,
  ListItem,
  Log,
  Menu,
  MessageRow,
  MessageText,
  MultiChoice,
  Page,
  PooldayRoot,
  Prism,
  Progress,
  Prose,
  RangeField,
  Readout,
  Row,
  Section,
  SelectorButton,
  ShareBar,
  Sheet,
  SidebarLayout,
  Spinner,
  Stack,
  Stats,
  StatusDot,
  StatusLine,
  Surface,
  Text,
  ThreadItem,
  Toggle,
  TokenSwatch,
  Toolbar,
  VisuallyHidden,
  Wordmark,
  WorkspaceBar,
  createActionList,
  createApprovalDialog,
  createButton,
  createDialog,
  createDisclosure,
  createDrawer,
  createField,
  createListItem,
  createMenu,
  createMessageRow,
  createNavigator,
  createNotice,
  createProse,
  createReadout,
  createSelectorButton,
  createSheet,
  createSingleChoice,
  createTextArea,
  createThinkingDisclosure,
  createThreadItem,
  createToggle,
  createTranscript,
  createWorkspace,
  createWorkspaceBar,
  type ApprovalDialogProps,
  type ChoiceInput,
  type ControlHandle,
  type DialogProps,
  type SingleChoiceProps,
} from '@reploid/poolday-ui';

afterEach(cleanup);

describe('scope, text and layout', () => {
  it('scopes tokens to a themed root and renders text roles from the type scale', () => {
    const { container } = render(
      PooldayRoot({
        theme: 'light',
        data: { 'data-test-root': true },
        children: [
          Text({ variant: 'title', as: 'h1', children: 'Title' }),
          Text({ muted: true, mono: true, children: 'id' }),
          VisuallyHidden({ children: 'Hidden name' }),
          Wordmark(),
        ],
      }),
    );
    const root = container.firstElementChild as HTMLElement;
    expect(root.className).toBe('pool-home');
    expect(root.dataset.poolTheme).toBe('light');
    expect(root.hasAttribute('data-test-root')).toBe(true);
    expect(screen.getByRole('heading', { level: 1, name: 'Title' }).className).toBe('pool-title');
    // Mono text also wraps anywhere: an identifier has no spaces to break at.
    expect(screen.getByText('id').className).toBe('pool-body pool-muted pool-mono pool-break');
    expect(screen.getByText('Hidden name').className).toBe('pool-visually-hidden');
    const wordmark = root.querySelector('[data-wordmark]') as HTMLElement;
    expect(wordmark).toBeTruthy();
    expect(within(wordmark).getByText('REPLOID').className).toBe('pool-visually-hidden');
    const wordmarkSvg = wordmark.querySelector('svg.pool-wordmark-svg');
    expect(wordmarkSvg).toBeTruthy();
    expect(wordmarkSvg?.querySelector('image')?.getAttribute('href')).toBe('/favicon.svg');
    expect(wordmarkSvg?.querySelectorAll('path')).toHaveLength(6);
    expect(wordmarkSvg?.querySelectorAll('rect')).toHaveLength(1);
  });

  it('wraps a long value anywhere on request and spaces a list of controls by a token gap', () => {
    render(
      PooldayRoot({
        children: [
          Text({
            variant: 'caption',
            wrapAnywhere: true,
            children: 'https://example.test/a-very-long-link',
          }),
          List({ data: { 'data-plain': true }, children: Text({ children: 'One' }) }),
          List({ gap: 'sm', data: { 'data-spaced': true }, children: Text({ children: 'Two' }) }),
        ],
      }),
    );
    expect(screen.getByText('https://example.test/a-very-long-link').className).toBe('pool-caption pool-break');
    expect(document.querySelector('[data-plain]')?.className).toBe('pool-group');
    expect(document.querySelector('[data-spaced]')?.className).toBe('pool-group pool-gap-sm');
  });

  it('lays out with token gaps only', () => {
    const { container } = render(
      Stack({
        gap: 'lg',
        children: [
          Row({ justify: 'between', gap: 'xs', children: Grow() }),
          Columns({ gap: 'sm', children: 'x' }),
          Divider(),
          Log({ label: 'Messages', children: 'm' }),
        ],
      }),
    );
    expect(container.querySelector('.pool-stack.pool-gap-lg')).toBeTruthy();
    expect(container.querySelector('.pool-row.pool-gap-xs.pool-row-between')).toBeTruthy();
    expect(container.querySelector('.pool-columns.pool-gap-sm')).toBeTruthy();
    expect(container.querySelector('hr.pool-divider')).toBeTruthy();
    expect(screen.getByRole('log', { name: 'Messages' }).getAttribute('aria-live')).toBe('polite');
  });

  it('keeps data attributes to data-* keys', () => {
    const data = { 'data-ok': 'yes', class: 'x', style: 'color:red' } as unknown as Record<`data-${string}`, string>;
    const { container } = render(Surface({ data, children: 's' }));
    const element = container.firstElementChild as HTMLElement;
    expect(element.getAttribute('data-ok')).toBe('yes');
    expect(element.getAttribute('style')).toBeNull();
    expect(element.className).toBe('pool-card');
  });

  it('renders surfaces, a card, a frame and facts', () => {
    render([
      Surface({ variant: 'well', children: 'w' }),
      Card({ title: 'Desktop', status: 'Ready', actions: Badge({ children: 'a' }), children: 'body' }),
      Frame({ width: 'narrow', label: 'Phone', children: 'f' }),
      Facts({ items: [['Model', 'Qwen']] }),
    ]);
    expect(screen.getByText('w').className).toBe('pool-well');
    expect(screen.getByRole('heading', { name: 'Desktop' })).toBeTruthy();
    expect(screen.getByRole('figure', { name: 'Phone' }).className).toBe('pool-frame pool-frame-narrow');
    expect(screen.getByText('Model').tagName).toBe('DT');
  });
});

describe('stats', () => {
  it('names a group of measured values and pairs each caption with its value', () => {
    const { container } = render(
      Stats({
        label: 'Recorded output tokens',
        items: [['Tokens supplied', '12'], ['Tokens consumed', '3']],
        data: { 'data-usage': true },
      }),
    );
    const group = container.querySelector('dl');
    expect(group?.getAttribute('aria-label')).toBe('Recorded output tokens');
    expect(group?.classList.contains('pool-stats')).toBe(true);
    expect(group?.getAttribute('data-usage')).toBe('');
    expect([...container.querySelectorAll('dt')].map((node) => node.textContent)).toEqual([
      'Tokens supplied',
      'Tokens consumed',
    ]);
    expect(screen.getByText('12').tagName).toBe('DD');
  });
});

describe('buttons', () => {
  it('runs an enabled action, and is disabled without one or while pending', async () => {
    const onPress = vi.fn();
    const handle = createButton({ variant: 'primary', label: 'Send', icon: 'send', onPress });
    render(handle.element);
    const button = screen.getByRole('button', { name: 'Send' });
    expect(button.className).toBe('pool-button btn-primary');
    button.focus();
    await userEvent.click(button);
    expect(onPress).toHaveBeenCalledTimes(1);
    handle.update({ variant: 'primary', label: 'Send', pending: true, pendingLabel: 'Sending', onPress });
    const pending = screen.getByRole('button', { name: 'Sending' });
    expect(pending).toBe(button);
    expect(document.activeElement).toBe(button);
    expect(pending).toHaveProperty('disabled', true);
    expect(pending.getAttribute('aria-busy')).toBe('true');
    handle.update({ label: 'Nothing' });
    const nothing = screen.getByRole('button', { name: 'Nothing' });
    expect(nothing).toBe(button);
    expect(nothing).toHaveProperty('disabled', true);
  });

  it('is operable from the keyboard and reports pressed and current states', async () => {
    const onPress = vi.fn();
    render([
      Button({ variant: 'quiet', label: 'Search', pressed: true, onPress }),
      Button({ variant: 'quiet', label: 'Docs', href: '/docs', current: true }),
    ]);
    await userEvent.tab();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Search' }));
    await userEvent.keyboard('{Enter}');
    await userEvent.keyboard(' ');
    expect(onPress).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Search' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('link', { name: 'Docs' }).getAttribute('aria-current')).toBe('page');
  });

  it('names an icon button by its label and hides its glyph', async () => {
    const onPress = vi.fn();
    const { container } = render(IconButton({ label: 'Close', icon: 'close', onPress }));
    const button = screen.getByRole('button', { name: 'Close' });
    expect(button.className).toBe('pool-button pool-icon btn-ghost');
    expect(container.querySelector('.pool-icon-box')?.getAttribute('aria-hidden')).toBe('true');
    await userEvent.click(button);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('fills a suggestion chip', async () => {
    const onPress = vi.fn();
    render(Chip({ label: 'Explain WebGPU', onPress }));
    await userEvent.click(screen.getByRole('button', { name: 'Explain WebGPU' }));
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('renders an icon in its centred box', () => {
    const { container } = render(Icon({ name: 'check', size: 'sm' }));
    expect(container.firstElementChild?.className).toBe('pool-icon-box pool-icon-box-sm');
    expect(container.querySelector('svg')?.getAttribute('viewBox')).toBe('0 0 24 24');
  });
});

describe('fields', () => {
  function mountControlledField() {
    let value = '';
    let error: string | undefined;
    const makeProps = () => ({
      label: 'Thread name',
      value,
      onChange: (next: string) => {
        value = next;
        handle.update(makeProps());
      },
      hint: 'Up to 256 characters.',
      error,
    });
    const handle = createField(makeProps());
    return {
      handle,
      setError(nextError: string | undefined) {
        error = nextError;
        handle.update(makeProps());
      },
    };
  }

  it('labels the field, links its hint and announces its error', async () => {
    const controlled = mountControlledField();
    render(controlled.handle.element);
    const input = screen.getByRole('textbox', { name: 'Thread name' });
    input.focus();
    await userEvent.type(input, 'Notes');
    expect((input as HTMLInputElement).value).toBe('Notes');
    expect(document.activeElement).toBe(input);
    expect(screen.getByText('Up to 256 characters.').id).toBe(input.getAttribute('aria-describedby'));
    controlled.setError('Too long');
    const invalid = screen.getByRole('textbox', { name: 'Thread name' });
    expect(invalid).toBe(input);
    expect(document.activeElement).toBe(invalid);
    expect(invalid.getAttribute('aria-invalid')).toBe('true');
    const error = document.getElementById(`${invalid.id}-error`) as HTMLElement;
    expect(error.textContent).toBe('Too long');
    expect(error.getAttribute('aria-live')).toBe('polite');
    expect(invalid.getAttribute('aria-describedby')).toContain(error.id);
  });

  it('submits a text area on Enter and adds a line on Shift+Enter', async () => {
    const onSubmit = vi.fn();
    let value = '';
    const makeProps = () => ({
      bare: true,
      label: 'Message',
      labelHidden: true,
      value,
      onChange: (next: string) => {
        value = next;
        areaHandle.update(makeProps());
      },
      onSubmit,
    });
    const areaHandle = createTextArea(makeProps());
    const { container } = render(InputGroup({ activity: 'executing', children: areaHandle.element }));
    const area = screen.getByRole('textbox', { name: 'Message' });
    expect(area).toBe(areaHandle.textarea);
    expect(area.className).toBe('pool-bare pool-body');
    expect(container.querySelector('.pool-input-group')?.getAttribute('data-activity')).toBe('executing');
    await userEvent.type(area, 'one{Shift>}{Enter}{/Shift}two');
    expect((area as HTMLTextAreaElement).value).toBe('one\ntwo');
    await userEvent.type(area, '{Enter}');
    expect(onSubmit).toHaveBeenCalledOnce();
  });

  it('preserves composing text through renders and stops preserving it when the draft changes', () => {
    const props = {
      label: 'Message',
      value: 'draft ',
      valueKey: 'first',
      onChange: vi.fn(),
      onSubmit: vi.fn(),
    };
    const handle = createTextArea(props);
    render(handle.element);
    const { textarea } = handle;
    textarea.focus();
    fireEvent.compositionStart(textarea);
    textarea.value = 'draft に';
    textarea.setSelectionRange(6, 7);
    handle.update({ ...props, value: 'updated draft', placeholder: 'Message…' });
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(textarea.value).toBe('draft に');
    expect([textarea.selectionStart, textarea.selectionEnd]).toEqual([6, 7]);
    expect(document.activeElement).toBe(textarea);
    expect(props.onSubmit).not.toHaveBeenCalled();

    fireEvent.compositionEnd(textarea);
    fireEvent.input(textarea);
    expect(props.onChange).toHaveBeenCalledWith('draft に');
    fireEvent.keyDown(textarea, { key: 'Enter' });
    expect(props.onSubmit).toHaveBeenCalledOnce();

    fireEvent.compositionStart(textarea);
    textarea.value = 'draft 日本';
    handle.update({ ...props, value: 'second draft', valueKey: 'second' });
    expect(textarea.value).toBe('second draft');
  });
});

describe('choices', () => {
  const options = [
    { value: 'local', title: 'This computer', status: 'Ready' },
    { value: 'desktop', title: 'Your desktop', status: 'Offline', disabled: true, fix: { label: 'Connect', onPress: vi.fn() } },
    { value: 'network', title: 'Contributors', status: 'Ready' },
  ] as const;

  function mountSingleChoice(layout: 'list' | 'segmented' = 'list') {
    let value: 'local' | 'desktop' | 'network' = 'local';
    const makeProps = (): SingleChoiceProps<'local' | 'desktop' | 'network'> =>
      layout === 'segmented'
        ? {
            label: 'Computer',
            value,
            onChange: (next) => {
              value = next;
              choice.update(makeProps());
            },
            options,
            layout: 'segmented',
          }
        : {
            label: 'Computer',
            value,
            onChange: (next) => {
              value = next;
              choice.update(makeProps());
            },
            options,
            layout: 'list',
          };
    const choice = createSingleChoice(makeProps());
    return choice.element;
  }

  it('is a radio group with exactly one checked row, a status line and a fix for a disabled row', async () => {
    render(mountSingleChoice());
    const group = screen.getByRole('radiogroup', { name: 'Computer' });
    const radios = within(group).getAllByRole('radio');
    expect(radios.filter((radio) => (radio as HTMLInputElement).checked)).toHaveLength(1);
    expect(screen.getByRole('radio', { name: 'This computer' }).getAttribute('aria-describedby')).toBeTruthy();
    expect(screen.getByRole('radio', { name: 'Your desktop' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: 'Connect' }).className).toContain('pool-option-fix');
    await userEvent.click(screen.getByText('Contributors'));
    expect(screen.getByRole('radio', { name: 'Contributors' })).toHaveProperty('checked', true);
    expect(screen.getByRole('radio', { name: 'This computer' })).toHaveProperty('checked', false);
  });

  it('moves the choice with arrow keys and keeps one tab stop', async () => {
    render(mountSingleChoice('segmented'));
    const local = screen.getByRole('radio', { name: 'This computer' });
    await userEvent.tab();
    expect(document.activeElement).toBe(local);
    await userEvent.keyboard('{ArrowRight}');
    // The disabled radio is skipped by the platform.
    expect(screen.getByRole('radio', { name: 'Contributors' })).toHaveProperty('checked', true);
    expect(document.activeElement).toBe(screen.getByRole('radio', { name: 'Contributors' }));
  });

  it('is a group of independent checkboxes', async () => {
    const onChange = vi.fn();
    render(
      MultiChoice({
        label: 'Share',
        values: ['files'],
        onChange,
        options: [
          { value: 'files', title: 'Model files' },
          { value: 'connection', title: 'Connection' },
        ],
      }),
    );
    expect(screen.getByRole('group', { name: 'Share' }).className).toBe('pool-options pool-options-multi');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Connection' }));
    expect(onChange).toHaveBeenCalledWith(['files', 'connection']);
  });

  it('switches a toggle with the keyboard and reports its state', async () => {
    let on = false;
    const makeProps = () => ({
      title: 'Network answers',
      status: on ? 'On' : 'Off',
      checked: on,
      onChange: (next: boolean) => {
        on = next;
        handle.update(makeProps());
      },
    });
    const handle = createToggle(makeProps());
    render(handle.element);
    const toggle = screen.getByRole('switch', { name: 'Network answers' });
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    toggle.focus();
    await userEvent.keyboard(' ');
    expect(screen.getByRole('switch', { name: 'Network answers' })).toBe(toggle);
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute('aria-checked')).toBe('true');
    expect(screen.getByText('On').id).toBe(toggle.getAttribute('aria-describedby'));
  });
});

describe('rows and sections', () => {
  it('renders actions, destinations, the one current row and static rows on one grid', async () => {
    const onPress = vi.fn();
    render(
      Section({
        title: 'Computers',
        note: 'Paired desktops answer only you.',
        children: List({
          children: [
            ListItem({ title: 'Action', status: 'Runs', onPress, icon: 'device' }),
            ListItem({ title: 'Destination', href: '/settings' }),
            ListItem({ title: 'Current', current: true, onPress: () => undefined }),
            ListItem({ title: 'Static', trailing: Badge({ tone: 'ready', children: 'Ready' }) }),
          ],
        }),
      }),
    );
    expect(screen.getByRole('region', { name: 'Computers' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: /Action/ }));
    expect(onPress).toHaveBeenCalledOnce();
    expect(screen.getByRole('link', { name: /Destination/ }).className).toBe('pool-action-row pool-plain');
    expect(document.querySelectorAll('[aria-current]')).toHaveLength(1);
    expect(screen.getByText('Static').closest('.pool-row-static')).toBeTruthy();
    expect(screen.getByText('Ready').className).toBe('pool-badge pool-tone-ready');
  });

  it('discloses detail natively and updates in place without losing summary focus', () => {
    const handle = createDisclosure({
      summary: 'Receipt',
      status: '1.4 s',
      quiet: true,
      children: Text({ children: 'inside' }),
    });
    const { container } = render(handle.element);
    const details = container.querySelector('details') as HTMLDetailsElement;
    const summary = container.querySelector('summary') as HTMLElement;
    expect(details.className).toBe('pool-disclosure pool-disclosure-quiet');
    summary.focus();
    fireEvent.click(summary);
    expect(details.open).toBe(true);
    handle.update({
      summary: 'Receipt',
      status: '2.1 s',
      quiet: true,
      open: true,
      children: Text({ children: 'inside' }),
    });
    expect(container.querySelector('details')).toBe(details);
    expect(container.querySelector('summary')).toBe(summary);
    expect(document.activeElement).toBe(summary);
    expect(details.open).toBe(true);
    expect(screen.getByText('2.1 s')).toBeTruthy();
  });
});

describe('feedback', () => {
  it('announces notices from regions that exist before any message', () => {
    const notice = createNotice({ tone: 'error' });
    render(notice.element);
    const alert = screen.getByRole('alert');
    expect(alert.textContent).toBe('');
    notice.update({ tone: 'error', children: 'Disconnected' });
    expect(screen.getByRole('alert')).toBe(alert);
    expect(alert.textContent).toBe('Disconnected');
  });

  it('keeps a focused notice action mounted while its status changes', () => {
    const action = Button({ label: 'Review model', onPress: vi.fn() });
    const notice = createNotice({ children: 'No computer is ready.', action });
    render(notice.element);
    const button = screen.getByRole('button', { name: 'Review model' });
    const before = button.parentElement;
    button.focus();
    notice.update({ children: 'Still looking for computers.', action });
    expect(button.parentElement).toBe(before);
    expect(document.activeElement).toBe(button);
    expect(screen.getByRole('status').textContent).toContain('Still looking for computers.');
  });

  it('labels progress and spinners, and reserves a status line', () => {
    render([
      Progress({ label: 'Download', value: 0.5 }),
      Progress({ label: 'Preparing' }),
      Spinner({ label: 'Loading' }),
      StatusLine({}),
      Badge({ tone: 'error', children: 'Failed' }),
    ]);
    expect(screen.getByRole('progressbar', { name: 'Download' }).getAttribute('value')).toBe('0.5');
    expect(screen.getByRole('progressbar', { name: 'Preparing' }).hasAttribute('value')).toBe(false);
    expect(screen.getAllByRole('status').some((node) => node.textContent === 'Loading')).toBe(true);
    expect(document.querySelector('.pool-status-line')).toBeTruthy();
  });

  it('previews a token through a parameter only', () => {
    const { container } = render(TokenSwatch({ name: '--pool-color-ink', kind: 'color' }));
    const swatch = container.firstElementChild as HTMLElement;
    expect(swatch.className).toBe('pool-swatch pool-swatch-color');
    expect(swatch.style.getPropertyValue('--pool-param-swatch')).toBe('var(--pool-color-ink)');
    const { container: bad } = render(TokenSwatch({ name: 'red; color: blue', kind: 'color' }));
    expect((bad.firstElementChild as HTMLElement).getAttribute('style')).toBeNull();
  });
});

describe('prose', () => {
  it('renders bounded Markdown without evaluating HTML, and links only safe URLs and named sources', () => {
    const { container } = render(
      Prose({
        label: 'Model output',
        markdown:
          '# Title\n**bold** and `code` [1] [2]\n\n- one\n- two\n\n<img src=x onerror=alert(1)> [site](https://example.org) [bad](javascript:alert(1))',
        sources: new Map([['1', 'source-1']]),
      }),
    );
    const prose = screen.getByLabelText('Model output');
    expect(prose.className).toBe('pool-prose pool-prose-blocks pool-body');
    expect(container.querySelector('img')).toBeNull();
    expect(prose.textContent).toContain('<img src=x onerror=alert(1)>');
    expect(screen.getByRole('link', { name: '[1]' }).getAttribute('href')).toBe('#source-1');
    expect(screen.queryByRole('link', { name: '[2]' })).toBeNull();
    expect(screen.getByRole('link', { name: 'site' }).getAttribute('rel')).toBe('noopener noreferrer');
    expect(screen.queryByRole('link', { name: 'bad' })).toBeNull();
    expect(screen.getAllByRole('listitem')).toHaveLength(2);
    expect(container.querySelector('strong')?.textContent).toBe('bold');
  });
});

describe('navigation', () => {
  it('marks exactly one item current, nested or not', async () => {
    const items = [
      { id: 'tokens', label: 'Tokens', children: [{ id: 'raw', label: 'Raw' }] },
      { id: 'primitives', label: 'Primitives' },
    ];
    let current = 'tokens';
    const makeProps = () => ({
      current,
      onSelect: (next: string) => {
        current = next;
        navHandle.update(makeProps());
      },
      items,
    });
    const navHandle = createNavigator(makeProps());
    render(SidebarLayout({ navLabel: 'Sections', nav: navHandle.element, children: Text({ children: 'main' }) }));
    const nav = screen.getByRole('navigation', { name: 'Sections' });
    expect(within(nav).getAllByRole('link').filter((link) => link.getAttribute('aria-current'))).toHaveLength(1);
    await userEvent.click(screen.getByRole('link', { name: 'Raw' }));
    const currentLinks = within(nav).getAllByRole('link').filter((link) => link.getAttribute('aria-current'));
    expect(currentLinks.map((link) => link.textContent)).toEqual(['Raw']);
    expect(screen.getByRole('main').textContent).toBe('main');
  });
});

describe('dialog and sheet', () => {
  function mountHost(scope: Scope, sheet = false) {
    let open = false;
    const footer = Button({
      variant: 'primary',
      label: 'Download',
      onPress: () => setOpen(false),
    });
    const body = Text({ children: 'Body' });
    const makeProps = (): DialogProps => ({
      title: 'Answer on',
      open,
      onClose: () => setOpen(false),
      closeLabel: 'Close',
      footerStatus: 'Not on this computer yet.',
      footer,
      children: body,
    });
    const shell = (sheet ? createSheet : createDialog)(scope, makeProps());
    const setOpen = (next: boolean) => {
      open = next;
      shell.update(makeProps());
    };
    const openBtn = Button({ label: 'Open', onPress: () => setOpen(true) });
    return {
      nodes: [openBtn, shell.element],
      shell,
      updateTitle(title: string) {
        shell.update({ ...makeProps(), title });
      },
    };
  }

  it('a tall sheet takes the taller fixed height; a dialog ignores it', () => {
    const { container } = render(
      PooldayRoot({
        children: [
          Sheet({
            title: 'Long',
            open: false,
            tall: true,
            onClose: () => {},
            closeLabel: 'Close',
            presentation: 'inline',
            data: { 'data-tall-sheet': true },
            children: Text({ children: 'Rows' }),
          }),
          Dialog({
            title: 'Short',
            open: false,
            tall: true,
            onClose: () => {},
            closeLabel: 'Close',
            presentation: 'inline',
            data: { 'data-tall-dialog': true },
            children: Text({ children: 'Body' }),
          }),
        ],
      }),
    );
    expect(container.querySelector('[data-tall-sheet]')?.className).toContain('pool-dialog-fixed pool-dialog-tall');
    expect(container.querySelector('[data-tall-dialog]')?.className).not.toContain('pool-dialog-tall');
  });

  it('opens modally, names itself by its title and closes on Escape and Close', async () => {
    let host!: ReturnType<typeof mountHost>;
    const { container } = render((scope) => {
      host = mountHost(scope, true);
      return host.nodes;
    });
    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.className).toContain('pool-dialog-fixed');
    expect(dialog.open).toBe(false);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(dialog.open).toBe(true);
    expect(screen.getByText('Body')).toBeTruthy();
    expect(dialog.getAttribute('aria-labelledby')).toBe(screen.getByRole('heading', { name: 'Answer on' }).id);
    const closeBtn = within(dialog).getByRole('button', { name: 'Close' });
    closeBtn.focus();
    host.updateTitle('Choose device');
    expect(container.querySelector('dialog')).toBe(dialog);
    expect(document.activeElement).toBe(closeBtn);
    expect(screen.getByRole('heading', { name: 'Choose device' })).toBeTruthy();
    dialog.dispatchEvent(new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(dialog.open).toBe(false));
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    expect(dialog.open).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open' }));
  });

  it('puts the reason first and the actions last in the footer', async () => {
    const { container } = render((scope) => mountHost(scope, false).nodes);
    await userEvent.click(screen.getByRole('button', { name: 'Open' }));
    const footer = container.querySelector('.pool-dialog-footer') as HTMLElement;
    expect(footer.firstElementChild?.textContent).toBe('Not on this computer yet.');
    expect(footer.lastElementChild?.textContent).toBe('Download');
  });

  it('shows the same shell inline for a panel', () => {
    render(
      Dialog({
        title: 'Connect a desktop',
        open: false,
        onClose: () => undefined,
        closeLabel: 'Close',
        presentation: 'inline',
        children: Text({ children: 'Steps' }),
      }),
    );
    const panel = screen.getByRole('dialog', { name: 'Connect a desktop' });
    expect(panel.className).toContain('pool-dialog-inline');
    expect(screen.getByText('Steps')).toBeTruthy();
  });
});

describe('records', () => {
  it('shows a record verbatim on an inset well', () => {
    const { container } = render(CodeBlock({ label: 'Permission record', children: '{\n  "id": 1\n}' }));
    const block = container.querySelector('pre') as HTMLElement;
    expect(block.className).toBe('pool-well pool-caption pool-mono');
    expect(block.textContent).toBe('{\n  "id": 1\n}');
    expect(block.getAttribute('aria-label')).toBe('Permission record');
  });

  it('states every share in words and sets only the share parameter', () => {
    render(ShareBar({ label: 'Recorded step time share: A 75%, B 25%', shares: [0.75, 0.25] }));
    const bar = screen.getByRole('img', { name: 'Recorded step time share: A 75%, B 25%' });
    expect(bar.className).toBe('pool-bar');
    expect([...bar.children].map((span) => (span as HTMLElement).style.getPropertyValue('--pool-param-share'))).toEqual([
      '0.75',
      '0.25',
    ]);
  });

  it('opens the chooser from its control and reports the chosen files once', async () => {
    const onFiles = vi.fn();
    const { container } = render(
      FilePicker({
        label: 'Data export file',
        accept: '.json',
        onFiles,
        data: { 'data-file': true },
        children: (open) => Button({ label: 'Import data', onPress: open }),
      }),
    );
    const input = container.querySelector('input[type=file]') as HTMLInputElement;
    expect(input.hidden).toBe(true);
    expect(input.getAttribute('aria-label')).toBe('Data export file');
    expect(input.hasAttribute('data-file')).toBe(true);
    const click = vi.spyOn(input, 'click');
    await userEvent.click(screen.getByRole('button', { name: 'Import data' }));
    expect(click).toHaveBeenCalledTimes(1);
    const file = new File(['{}'], 'export.json', { type: 'application/json' });
    await userEvent.upload(input, file);
    expect(onFiles).toHaveBeenCalledWith([file]);
    expect(input.value).toBe('');
  });

  it('labels a data table with column headers and, when asked, row headers', () => {
    render(
      DataTable({
        label: 'Study results',
        columns: ['Task', 'Actual'],
        rows: [['Arithmetic', 'A']],
        rowHeaders: true,
        data: { 'data-results': true },
      }),
    );
    const table = screen.getByRole('table', { name: 'Study results' });
    expect(table.parentElement?.className).toBe('pool-table');
    expect(table.parentElement?.hasAttribute('data-results')).toBe(true);
    expect(screen.getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Task', 'Actual']);
    expect(screen.getByRole('rowheader').textContent).toBe('Arithmetic');
    expect(screen.getByRole('cell').textContent).toBe('A');
  });

  it("reports a range value as a number and writes it in the caller's words", () => {
    const onChange = vi.fn();
    render(
      RangeField({
        label: 'Confidence',
        value: 50,
        step: 10,
        format: (value) => `${value}%`,
        onChange,
        data: { 'data-confidence': true },
      }),
    );
    const slider = screen.getByRole('slider', { name: 'Confidence' }) as HTMLInputElement;
    expect(slider.getAttribute('aria-valuetext')).toBe('50%');
    expect(slider.hasAttribute('data-confidence')).toBe(true);
    expect(screen.getByText('50%').tagName).toBe('OUTPUT');
    fireEvent.change(slider, { target: { value: '70' } });
    expect(onChange).toHaveBeenCalledWith(70);
  });
});

describe('workspace', () => {
  function mountFrame(scope: Scope, onClose?: () => void) {
    let open = false;
    const threadsBtn = BarButton({
      icon: 'threads',
      label: 'Threads',
      href: '?view=threads',
      current: open,
      controls: 'threads',
      onPress: () => setOpen(!open),
    });
    const bar = WorkspaceBar(
      {
        label: 'Workspace destinations',
        lead: threadsBtn,
        children: BarButton({
          icon: 'settings',
          label: 'Settings',
          href: '?view=settings',
          onPress: () => undefined,
        }),
      },
      scope,
    );
    const drawerContent = Button({ label: 'New thread', onPress: () => undefined });
    const makeDrawerProps = () => ({
      id: 'threads',
      side: 'start' as const,
      title: 'Threads',
      open,
      onClose: () => {
        setOpen(false);
        onClose?.();
      },
      closeLabel: 'Close',
      children: drawerContent,
    });
    const drawer = createDrawer(scope, makeDrawerProps());
    const mainContent = Text({ children: 'Conversation' });
    const makeWorkspaceProps = () => ({
      bar,
      start: drawer.element,
      children: mainContent,
    });
    const workspace = createWorkspace(scope, makeWorkspaceProps());
    const setOpen = (next: boolean) => {
      open = next;
      threadsBtn.setAttribute('aria-expanded', String(open));
      drawer.update(makeDrawerProps());
      workspace.update(makeWorkspaceProps());
    };
    return workspace.element;
  }

  it('names its bar, links each destination and reports the current one', () => {
    render((scope) => mountFrame(scope));
    const nav = screen.getByRole('navigation', { name: 'Workspace destinations' });
    expect(nav.className).toBe('pool-workspace-bar pool-surface');
    const threads = within(nav).getByRole('link', { name: 'Threads' });
    expect(threads.getAttribute('href')).toBe('?view=threads');
    expect(threads.getAttribute('aria-expanded')).toBe('false');
    expect(screen.getByRole('main').className).toBe('pool-workspace-main');
  });

  it('opens a drawer on a plain click, focuses its heading, and returns focus to its opener when closed', async () => {
    const onClose = vi.fn();
    render((scope) => mountFrame(scope, onClose));
    const threads = screen.getByRole('link', { name: 'Threads' });
    await userEvent.click(threads);
    expect(threads.hasAttribute('aria-current')).toBe(false);
    expect(threads.getAttribute('aria-expanded')).toBe('true');
    const drawer = document.getElementById('threads') as HTMLElement;
    expect(drawer.hidden).toBe(false);
    expect(document.activeElement).toBe(within(drawer).getByRole('heading', { name: 'Threads' }));
    await userEvent.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
    expect(drawer.hidden).toBe(true);
    expect(document.activeElement).toBe(threads);
  });

  it('makes the main column inert while an open drawer covers it, and closes that drawer on Escape from the bar', async () => {
    // jsdom has no layout: lay the drawer over the whole main column, as a phone does.
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const box = this.classList.contains('pool-drawer')
        ? { left: 8, right: 382 }
        : this.classList.contains('pool-workspace-main')
          ? { left: 8, right: 382 }
          : { left: 0, right: 0 };
      return { ...box, top: 0, bottom: 10, width: box.right - box.left, height: 10, x: box.left, y: 0, toJSON: () => box } as DOMRect;
    });
    try {
      const onClose = vi.fn();
      render((scope) => mountFrame(scope, onClose));
      const threads = screen.getByRole('link', { name: 'Threads' });
      const main = document.querySelector('.pool-workspace-main') as HTMLElement;
      expect(main.hasAttribute('inert')).toBe(false);
      await userEvent.click(threads);
      expect(main.hasAttribute('inert')).toBe(true);
      expect(main.hasAttribute('data-covered')).toBe(true);
      threads.focus();
      await userEvent.keyboard('{Escape}');
      expect(onClose).toHaveBeenCalledOnce();
      expect(main.hasAttribute('inert')).toBe(false);
    } finally {
      rect.mockRestore();
    }
  });

  it('keeps a drawer that lies beside the main column open when Escape is pressed outside it', async () => {
    const onClose = vi.fn();
    render((scope) => mountFrame(scope, onClose));
    const threads = screen.getByRole('link', { name: 'Threads' });
    await userEvent.click(threads);
    expect((document.querySelector('.pool-workspace-main') as HTMLElement).hasAttribute('inert')).toBe(false);
    threads.focus();
    await userEvent.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
  });

  it('leaves a modified click to the browser, as a link does', () => {
    const onPress = vi.fn();
    render(BarButton({ icon: 'peers', label: 'Computers', href: '?view=computers', onPress }));
    const link = screen.getByRole('link', { name: 'Computers' });
    const modified = fireEvent.click(link, { metaKey: true });
    expect(modified).toBe(true);
    expect(onPress).not.toHaveBeenCalled();
    expect(fireEvent.click(link)).toBe(false);
    expect(onPress).toHaveBeenCalledOnce();
  });
});

describe('conversation', () => {
  it('keeps a reader at the bottom as output arrives, and lays the column out once', () => {
    let transcript!: ReturnType<typeof createTranscript>;
    const { container } = render((scope) => {
      transcript = createTranscript(scope, {
        label: 'Messages',
        conversation: 'a',
        children: MessageRow({
          role: 'user',
          children: MessageText({ label: 'Your message', children: 'Hello' }),
        }),
      });
      return ConversationLayout({
        transcript: transcript.element,
        composer: Text({ children: 'Composer' }),
      });
    });
    const log = screen.getByRole('log', { name: 'Messages' });
    expect(log.getAttribute('aria-live')).toBe('polite');
    const scroller = log.parentElement as HTMLElement;
    expect(scroller.className).toBe('pool-transcript');
    expect(container.querySelector('.pool-conversation-composer')?.textContent).toBe('Composer');
    transcript.update({
      label: 'Messages',
      conversation: 'b',
      children: MessageRow({ role: 'assistant', author: 'Thinking…' }),
    });
    expect(screen.getByRole('log', { name: 'Messages' })).toBe(log);
    expect(screen.getByText('Thinking…')).toBeTruthy();
    expect(container.querySelector('article')?.className).toBe('pool-message pool-message-assistant');
  });

  it("places the person's words on a bubble and an answer across the column", () => {
    const { container } = render([
      MessageRow({
        role: 'user',
        footer: Text({ as: 'span', children: 'footer' }),
        children: MessageText({ label: 'Your message', children: 'Hi' }),
      }),
      MessageRow({ role: 'assistant', children: Text({ children: 'Answer' }) }),
    ]);
    const [user, answer] = [...container.querySelectorAll('article')];
    expect(user?.className).toBe('pool-message pool-message-user pool-reveal-host');
    expect(answer?.className).toBe('pool-message pool-message-assistant');
    expect(screen.getByLabelText('Your message').className).toBe('pool-message-text pool-well pool-body');
  });

  it("names a selector by its choice and availability, and hides its parts' separators", async () => {
    const onPress = vi.fn();
    render(
      SelectorButton({
        label: 'Answer on This computer · Qwen, Ready',
        status: 'ready',
        parts: [{ text: 'This computer', data: { 'data-source': true } }, { text: 'Qwen' }],
        onPress,
      }),
    );
    const button = screen.getByRole('button', { name: 'Answer on This computer · Qwen, Ready' });
    expect(button.getAttribute('aria-haspopup')).toBe('dialog');
    expect(button.querySelector('[data-availability]')?.getAttribute('data-availability')).toBe('ready');
    expect(button.querySelector('[data-source]')?.textContent).toBe('This computer');
    await userEvent.click(button);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it('marks availability with a dot: filled, pulsing or hollow', () => {
    const { container } = render([
      StatusDot({ state: 'ready' }),
      StatusDot({ state: 'waiting' }),
      StatusDot({ state: 'unavailable' }),
    ]);
    expect([...container.querySelectorAll('span')].map((dot) => dot.className)).toEqual([
      'pool-dot',
      'pool-dot pool-dot-pulse',
      'pool-dot pool-dot-open',
    ]);
  });

  it('shows thinking as one muted disclosure that streams, counts and closes when the answer starts', () => {
    vi.useFakeTimers();
    vi.setSystemTime(10_000);
    const scope = createScope();
    try {
      const handle = createThinkingDisclosure(scope, {
        summary: 'Thinking…',
        text: 'First',
        streaming: true,
        since: 7_000,
        status: (s) => `${s}s`,
      });
      const { container } = render(handle.element);
      const details = container.querySelector('details') as HTMLDetailsElement;
      const region = container.querySelector('.pool-thinking') as HTMLElement;
      expect(details.className).toContain('pool-disclosure-quiet');
      expect(region.className).toContain('pool-thinking-live');
      expect(container.querySelector('summary')?.textContent).toContain('Thinking…');
      expect(container.querySelector('summary')?.textContent).toContain('3s');
      handle.update({
        summary: 'Thinking…',
        text: 'First thought, then more',
        streaming: true,
        since: 7_000,
        status: (s) => `${s}s`,
      });
      expect(region.textContent).toBe('First thought, then more');
      details.open = true;
      fireEvent(details, new Event('toggle'));
      handle.update({
        summary: 'Thought for 4s',
        text: 'First thought, then more',
        streaming: false,
        since: 7_000,
        status: (s) => `${s}s`,
      });
      expect(details.open).toBe(false);
      expect(container.querySelector('summary')?.textContent).toBe('Thought for 4s');
      expect(container.querySelector('.pool-thinking')?.className).toBe('pool-thinking');
    } finally {
      scope.dispose();
      vi.useRealTimers();
    }
  });

  it('reads each measurement on focus and drops unrecorded ones', () => {
    render(
      Readout({
        items: [
          { icon: 'clock', text: '3.1 s', title: 'Generation time' },
          { icon: 'tokens', text: '', title: null },
        ],
      }),
    );
    const time = screen.getByLabelText('Generation time');
    expect(time.tabIndex).toBe(0);
    expect(screen.queryAllByRole('generic', { name: /tokens/ })).toHaveLength(0);
  });

  it('closes a menu after a choice and returns focus to its button', async () => {
    const rename = vi.fn();
    const { container } = render((scope) =>
      Menu({ label: 'Actions for Ocean tides', items: [{ label: 'Rename', onPress: rename }] }, scope),
    );
    const details = container.querySelector('details') as HTMLDetailsElement;
    const summary = container.querySelector('summary') as HTMLElement;
    expect(summary.getAttribute('aria-label')).toBe('Actions for Ocean tides');
    details.open = true;
    await userEvent.click(screen.getByRole('button', { name: 'Rename' }));
    expect(rename).toHaveBeenCalledOnce();
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(summary);
  });

  it('folds a menu away when focus leaves it, without pulling focus back', async () => {
    const { container } = render((scope) => [
      Menu({ label: 'Actions for Ocean tides', items: [{ label: 'Rename', onPress: () => undefined }] }, scope),
      Button({ label: 'Elsewhere', onPress: () => undefined }),
    ]);
    const details = container.querySelector('details') as HTMLDetailsElement;
    details.open = true;
    screen.getByRole('button', { name: 'Rename' }).focus();
    await userEvent.tab();
    expect(details.open).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Elsewhere' }));
  });

  it('marks exactly the current thread, names it with its state, and keeps its menu beside it', async () => {
    const onPress = vi.fn();
    render((scope) => [
      ThreadItem({
        title: 'Tides',
        digest: 'Complete',
        monogram: 'T',
        time: '2m',
        current: true,
        label: 'Tides: Complete',
        onPress,
        menu: Menu({ label: 'Actions for Tides', items: [] }, scope),
      }),
      ThreadItem({
        title: 'Sky',
        digest: 'Generating',
        monogram: 'S',
        time: 'now',
        mark: 'working',
        activity: 'executing',
        label: 'Sky: Generating',
        onPress: () => undefined,
      }),
    ]);
    const tides = screen.getByRole('button', { name: 'Tides: Complete' });
    expect(tides.getAttribute('aria-current')).toBe('true');
    expect(screen.getByRole('button', { name: 'Sky: Generating' }).getAttribute('aria-current')).toBe('false');
    expect(screen.getByRole('button', { name: 'Sky: Generating' }).getAttribute('data-activity')).toBe('executing');
    await userEvent.click(tides);
    expect(onPress).toHaveBeenCalledOnce();
  });

  it("keeps a toolbar's controls in one named row", () => {
    render(
      Toolbar({
        label: 'Composer controls',
        children: [
          Button({ label: 'Attach', onPress: () => undefined }),
          Button({ label: 'Send', onPress: () => undefined }),
        ],
      }),
    );
    const bar = screen.getByRole('toolbar', { name: 'Composer controls' });
    expect(bar.className).toBe('pool-toolbar');
    expect(within(bar).getAllByRole('button')).toHaveLength(2);
  });
});

describe('grouped choices', () => {
  it('groups options in one radio group, browses with arrows, commits on Enter or a second click, and offers a deeper step', async () => {
    const onChange = vi.fn();
    const onCommit = vi.fn();
    const inspect = vi.fn();
    let value = 'a';
    const makeProps = (): SingleChoiceProps<string> => ({
      label: 'Model',
      value,
      onChange: (next: string, input: ChoiceInput) => {
        value = next;
        onChange(next, input);
        choice.update(makeProps());
      },
      onCommit,
      groups: [
        { id: 'local', label: 'On this computer', options: [{ value: 'a', title: 'Model A', status: 'On this computer' }] },
        {
          id: 'shared',
          label: 'Public network',
          options: [
            {
              value: 'b',
              title: 'Model B',
              status: 'Ready · 2 computers',
              action: { label: 'View 2 computers serving Model B', icon: 'next', onPress: inspect },
            },
          ],
        },
        { id: 'empty', label: 'Your private computers', options: [], empty: 'No private computer is connected.' },
        {
          id: 'unavailable',
          label: 'Unavailable · 1',
          folded: true,
          options: [{ value: 'c', title: 'Model C', status: 'Unavailable', disabled: true }],
        },
      ],
    });
    const choice = createSingleChoice(makeProps());
    render(choice.element);
    const group = screen.getByRole('radiogroup', { name: 'Model' });
    expect(within(group).getAllByRole('radio')).toHaveLength(3);
    expect(within(group).getByRole('group', { name: 'Public network' })).toBeTruthy();
    expect(screen.getByText('No private computer is connected.')).toBeTruthy();
    const a = screen.getByRole('radio', { name: 'Model A' });
    a.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(onChange).toHaveBeenLastCalledWith('b', { browsing: true });
    await userEvent.keyboard('{Enter}');
    expect(onCommit).toHaveBeenLastCalledWith('b');
    await userEvent.click(screen.getByRole('radio', { name: 'Model A' }));
    expect(onChange).toHaveBeenLastCalledWith('a', { browsing: false });
    await userEvent.click(screen.getByRole('radio', { name: 'Model A' }));
    expect(onCommit).toHaveBeenLastCalledWith('a');
    await userEvent.click(screen.getByRole('button', { name: 'View 2 computers serving Model B' }));
    expect(inspect).toHaveBeenCalledOnce();
  });
});

describe('decorative prism', () => {
  it('stays out of the accessibility tree, runs its enhancer on the shell and cleans it up', () => {
    const cleanupEnhancer = vi.fn();
    const enhance = vi.fn((shell: HTMLElement) => {
      shell.dataset.prismState = 'ready';
      return cleanupEnhancer;
    });
    const { container, unmount } = render((scope) => Prism({ enhance }, scope));
    const shell = container.querySelector('.pool-prism-art') as HTMLElement;
    expect(shell.getAttribute('aria-hidden')).toBe('true');
    expect(shell.querySelector('[data-pool-prism-canvas]')).toBeTruthy();
    expect(shell.querySelector('svg.pool-prism-still')).toBeTruthy();
    expect(enhance).toHaveBeenCalledWith(shell);
    expect(shell.dataset.prismState).toBe('ready');
    unmount();
    expect(cleanupEnhancer).toHaveBeenCalledTimes(1);
  });

  it('renders the still artwork alone without an enhancer, with distinct gradient ids per prism', () => {
    const { container } = render((scope) => [Prism({}, scope), Prism({}, scope)]);
    const ids = [...container.querySelectorAll('linearGradient')].map((node) => node.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(container.querySelectorAll('.pool-prism-art')).toHaveLength(2);
  });
});

describe('canonical compositions', () => {
  it('renders EmptyState with title, description, and action', async () => {
    const onAction = vi.fn();
    render(
      PooldayRoot({
        children: EmptyState({
          title: 'No invites',
          description: 'Create a guest link.',
          action: Button({ label: 'Create', onPress: onAction }),
          data: { 'data-empty-state': true },
        }),
      }),
    );
    expect(screen.getByText('No invites')).toBeTruthy();
    expect(screen.getByText('Create a guest link.')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Create' }));
    expect(onAction).toHaveBeenCalledTimes(1);
  });

  it('opens and closes DetailSheet in both uncontrolled and controlled modes', async () => {
    const onOpenChange = vi.fn();
    render((scope) =>
      PooldayRoot({
        children: List({
          children: DetailSheet(
            {
              title: 'Advanced',
              status: '2 options',
              closeLabel: 'Close',
              onOpenChange,
              data: { 'data-detail-trigger': true },
              sheetData: { 'data-detail-sheet': true },
              children: Text({ children: 'Sheet body' }),
            },
            scope,
          ),
        }),
      }),
    );
    expect(screen.queryByText('Sheet body')).toBeNull();
    await userEvent.click(screen.getByRole('button', { name: /Advanced/ }));
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    expect(screen.getByText('Sheet body')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(onOpenChange).toHaveBeenLastCalledWith(false);
    expect(screen.queryByText('Sheet body')).toBeNull();
  });
});

it('exposes setting help to assistive technology and keyboard or touch popover controls', () => {
  render(Toggle({ title: 'Network answers', help: 'Applies to this network.', checked: true, onChange: () => undefined }));
  const control = screen.getByRole('switch', { name: 'Network answers' });
  const help = screen.getByRole('button', { name: 'About Network answers' });
  const tipId = help.getAttribute('popovertarget')!;
  expect(help.getAttribute('aria-describedby')).toBe(tipId);
  expect(control.getAttribute('aria-describedby')).toBe(tipId);
  expect(document.getElementById(tipId)?.textContent).toBe('Applies to this network.');
});

describe('Page and ApprovalDialog', () => {
  it('gives a page one h1 before its content', () => {
    render(Page({ title: 'Settings', children: Text({ children: 'Storage' }) }));
    expect(screen.getAllByRole('heading', { level: 1 }).map((node) => node.textContent)).toEqual(['Settings']);
  });

  it('acts only on the named confirmation, and cannot while it has no action', async () => {
    const onConfirm = vi.fn();
    const onCancel = vi.fn();
    const body = Text({ children: 'Example model' });
    const makeProps = (confirm?: () => void): ApprovalDialogProps => ({
      presentation: 'inline',
      title: 'Review download',
      open: true,
      onCancel,
      closeLabel: 'Close',
      cancelLabel: 'Cancel',
      confirmLabel: 'Download',
      onConfirm: confirm,
      status: '2 GB',
      children: body,
    });
    let dialogHandle!: ControlHandle<HTMLElement, ApprovalDialogProps>;
    render((scope) => {
      dialogHandle = createApprovalDialog(scope, makeProps());
      return dialogHandle.element;
    });
    const dialogEl = screen.getByRole('dialog', { name: 'Review download' });
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onConfirm).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toBe('2 GB');
    dialogHandle.update(makeProps(onConfirm));
    expect(screen.getByRole('dialog', { name: 'Review download' })).toBe(dialogEl);
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onConfirm).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Download' }));
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('uses a lighter stroke on the next chevron icon than standard icons', () => {
    const nextView = render(Icon({ name: 'next' }));
    const nextSvg = nextView.container.querySelector('svg');
    expect(nextSvg?.getAttribute('stroke-width')).toBe('1.15');
    expect(nextSvg?.querySelector('path')?.getAttribute('d')).toBe('m10 8 4 4-4 4');

    const checkView = render(Icon({ name: 'check' }));
    expect(checkView.container.querySelector('svg')?.getAttribute('stroke-width')).toBe('1.5');
  });
});

describe('Audit regression guards (WorkspaceBar, MessageRow, Dialog, ListItem, Field)', () => {
  it('keeps <nav> as direct child of Workspace via createWorkspaceBar across compact switches', () => {
    let navHandle!: ReturnType<typeof createWorkspaceBar>;
    const { container } = render((scope) => {
      navHandle = createWorkspaceBar(scope, {
        label: 'Workspace',
        lead: [Button({ label: 'Chat', onPress: () => undefined })],
        children: Button({ label: 'Settings', onPress: () => undefined }),
      });
      return createWorkspace(scope, {
        bar: navHandle.element,
        children: Text({ children: 'Body' }),
      }).element;
    });
    const workspace = container.firstElementChild as HTMLElement;
    const initialNav = workspace.querySelector(':scope > nav');
    expect(initialNav).toBe(navHandle.element);
    expect(initialNav?.querySelector('[data-workspace-menu]')).toBeNull();

    navHandle.update({
      label: 'Workspace',
      compactLabel: 'Menu',
      lead: [Button({ label: 'Chat', onPress: () => undefined })],
      children: Button({ label: 'Settings', onPress: () => undefined }),
    });
    expect(workspace.querySelector(':scope > nav')).toBe(initialNav);
    expect(initialNav?.querySelector('[data-workspace-menu]')).toBeTruthy();
  });

  it('preserves footer button focus in createMessageRow across streaming updates', () => {
    const retry = Button({ label: 'Retry', onPress: () => undefined });
    const row = createMessageRow({
      role: 'assistant',
      children: Text({ children: 'chunk 1' }),
      footer: [retry],
    });
    document.body.appendChild(row.element);
    retry.focus();
    expect(document.activeElement).toBe(retry);

    row.update({
      role: 'assistant',
      children: Text({ children: 'chunk 1 chunk 2' }),
      footer: [retry],
    });
    expect(document.activeElement).toBe(retry);
    row.element.remove();
  });

  it('ignores inside-to-backdrop drag clicks and syncs state on external dialog close', async () => {
    const onClose = vi.fn();
    let handle!: ReturnType<typeof createDialog>;
    render((scope) => {
      handle = createDialog(scope, {
        title: 'Confirm',
        open: true,
        onClose,
        closeLabel: 'Close',
        children: Text({ children: 'Details' }),
      });
      return handle.element;
    });
    const dialogEl = handle.element as HTMLDialogElement;
    await waitFor(() => expect(dialogEl.hasAttribute('open') || dialogEl.open).toBe(true));
    if (!dialogEl.open) Object.defineProperty(dialogEl, 'open', { configurable: true, get: () => dialogEl.hasAttribute('open') });
    vi.spyOn(dialogEl, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 300,
      top: 100,
      bottom: 300,
      width: 200,
      height: 200,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    // Pointer down inside content, release outside -> must NOT trigger backdrop close.
    const inner = screen.getByText('Details');
    fireEvent(inner, new MouseEvent('pointerdown', { bubbles: true, clientX: 150, clientY: 150 }));
    fireEvent(dialogEl, new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
    expect(onClose).not.toHaveBeenCalled();

    // Pointer down on backdrop, click on backdrop -> triggers onClose.
    fireEvent(dialogEl, new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }));
    fireEvent(dialogEl, new MouseEvent('click', { bubbles: true, clientX: 10, clientY: 10, detail: 1 }));
    expect(onClose).toHaveBeenCalledTimes(1);

    // Native close event without update() still invokes onClose and restores open tracking.
    dialogEl.dispatchEvent(new Event('close'));
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('throws when createListItem receives onPress after static div creation', () => {
    const row = createListItem({ title: 'Static row' });
    expect(() => row.update({ title: 'Interactive', onPress: () => undefined })).toThrow(
      /cannot attach onPress after construction/i,
    );
  });

  it('avoids rewriting identical field error text during repeated updates', () => {
    const field = createField({ label: 'Name', value: '', error: 'Required', onChange: () => undefined });
    const errorEl = field.element.querySelector('[aria-live="polite"]')!;
    const setter = vi.fn();
    const desc = Object.getOwnPropertyDescriptor(Node.prototype, 'textContent')!;
    Object.defineProperty(errorEl, 'textContent', {
      configurable: true,
      get: () => desc.get!.call(errorEl),
      set: (value: string) => {
        setter(value);
        desc.set!.call(errorEl, value);
      },
    });
    field.update({ label: 'Name', value: 'a', error: 'Required', onChange: () => undefined });
    expect(setter).not.toHaveBeenCalled();
    field.update({ label: 'Name', value: 'ab', error: '', onChange: () => undefined });
    expect(setter).toHaveBeenCalledWith('');
  });

  it('preserves inner DOM nodes across updates between mousedown and click on Button, ActionList, ThreadItem, ListItem, SelectorButton, and Disclosure', async () => {
    const onButtonPress = vi.fn();
    const btn = createButton({ label: 'Threads', icon: 'threads', pressed: false, onPress: onButtonPress });
    const btnSpan = btn.element.querySelector('span:last-child')!;
    const btnIcon = btn.element.querySelector('.pool-icon-box')!;
    fireEvent.mouseDown(btnSpan);
    btn.update({ label: 'Threads', icon: 'threads', pressed: true, onPress: onButtonPress });
    expect(btn.element.querySelector('span:last-child')).toBe(btnSpan);
    expect(btn.element.querySelector('.pool-icon-box')).toBe(btnIcon);
    fireEvent.mouseUp(btnSpan);
    fireEvent.click(btnSpan);
    expect(onButtonPress).toHaveBeenCalledTimes(1);

    const onAction = vi.fn();
    const actionList = createActionList({ actions: [{ id: 'save', label: 'Save' }], onAction });
    const actionBtn = actionList.element.querySelector('button')!;
    const actionSpan = actionBtn.querySelector('span')!;
    actionList.update({ actions: [{ id: 'save', label: 'Save now', primary: true }], onAction });
    expect(actionList.element.querySelector('button')).toBe(actionBtn);
    expect(actionList.element.querySelector('button span')).toBe(actionSpan);
    expect(actionSpan.textContent).toBe('Save now');

    const onThreadPress = vi.fn();
    const thread = createThreadItem({
      title: 'Initial thread',
      digest: 'First digest',
      monogram: 'I',
      time: '10:00',
      current: false,
      label: 'Initial thread',
      onPress: onThreadPress,
    });
    const titleEl = thread.element.querySelector('.pool-thread-title')!;
    const digestEl = thread.element.querySelector('.pool-thread-digest')!;
    const monogramEl = thread.element.querySelector('.pool-thread-monogram')!;
    fireEvent.mouseDown(titleEl);
    thread.update({
      title: 'Updated thread',
      digest: 'Second digest',
      monogram: 'U',
      mark: 'working',
      time: '10:01',
      current: true,
      label: 'Updated thread',
      onPress: onThreadPress,
    });
    expect(thread.element.querySelector('.pool-thread-title')).toBe(titleEl);
    expect(thread.element.querySelector('.pool-thread-digest')).toBe(digestEl);
    expect(thread.element.querySelector('.pool-thread-monogram')).toBe(monogramEl);
    fireEvent.mouseUp(titleEl);
    fireEvent.click(titleEl);
    expect(onThreadPress).toHaveBeenCalledTimes(1);

    const onRowPress = vi.fn();
    const row = createListItem({ title: 'Computer', status: 'Ready', icon: 'device', onPress: onRowPress });
    const rowTitle = row.element.querySelector('.pool-row-title')!;
    const rowIcon = row.element.querySelector('.pool-icon-box')!;
    row.update({ title: 'Computer', status: 'Working', icon: 'device', onPress: onRowPress });
    expect(row.element.querySelector('.pool-row-title')).toBe(rowTitle);
    expect(row.element.querySelector('.pool-icon-box')).toBe(rowIcon);

    const selector = createSelectorButton({
      label: 'Answer on',
      status: 'ready',
      parts: [{ text: 'Contributors' }, { text: 'Qwen' }],
      onPress: () => undefined,
    });
    const partsEl = selector.element.querySelector('.pool-selector-parts')!;
    const dotEl = selector.element.querySelector('.pool-dot')!;
    selector.update({
      label: 'Answer on',
      status: 'waiting',
      parts: [{ text: 'Contributors' }, { text: 'Qwen' }],
      onPress: () => undefined,
    });
    expect(selector.element.querySelector('.pool-selector-parts')).toBe(partsEl);
    expect(selector.element.querySelector('.pool-dot')).toBe(dotEl);

    const disc = createDisclosure({ quiet: true, summary: 'Thinking', status: '1s', children: Text({ children: 'thought' }) });
    const summaryTextWrap = disc.element.querySelector('summary .pool-row-text')!;
    disc.update({ quiet: true, summary: 'Thinking', status: '2s', children: Text({ children: 'thought' }) });
    expect(disc.element.querySelector('summary .pool-row-text')).toBe(summaryTextWrap);
  });

  it('preserves ApprovalDialog footer buttons and inner label spans across updates between mousedown and click', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn();
    const body = Text({ children: 'Approve this route?' });
    const makeProps = (label: string, confirm?: () => void): ApprovalDialogProps => ({
      title: 'Who can read it?',
      open: true,
      presentation: 'inline',
      onCancel,
      closeLabel: 'Close',
      cancelLabel: 'Cancel',
      confirmLabel: label,
      onConfirm: confirm,
      cancelData: { 'data-approval-cancel': true },
      confirmData: { 'data-approval-confirm': true },
      status: 'Peer status updated',
      children: body,
    });
    let dialogHandle!: ControlHandle<HTMLElement, ApprovalDialogProps>;
    render((scope) => {
      dialogHandle = createApprovalDialog(scope, makeProps('Apply'));
      return dialogHandle.element;
    });
    const cancelBtn = dialogHandle.element.querySelector<HTMLButtonElement>('[data-approval-cancel]')!;
    const cancelSpan = cancelBtn.querySelector('span')!;
    const confirmBtn = dialogHandle.element.querySelector<HTMLButtonElement>('[data-approval-confirm]')!;
    const confirmSpan = confirmBtn.querySelector('span')!;

    cancelBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    confirmBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    dialogHandle.update(makeProps('Apply now', onConfirm));

    expect(dialogHandle.element.querySelector('[data-approval-cancel]')).toBe(cancelBtn);
    expect(cancelBtn.querySelector('span')).toBe(cancelSpan);
    expect(cancelBtn.isConnected).toBe(true);
    expect(dialogHandle.element.querySelector('[data-approval-confirm]')).toBe(confirmBtn);
    expect(confirmBtn.querySelector('span')).toBe(confirmSpan);
    expect(confirmSpan.textContent).toBe('Apply now');
    expect(confirmBtn.isConnected).toBe(true);

    confirmBtn.click();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('memoizes unchanged Prose renders, preserves Menu/Readout/Thinking nodes, and skips main-subtree Workspace reflows', async () => {
    const scope = createScope();
    try {
      const prose = createProse(scope, {
        markdown: 'Hello **world** [1](#s1)',
        sources: new Map([['s1', 'Source 1']]),
        label: 'Model output',
      });
      const firstPara = prose.element.querySelector('p')!;
      prose.update({
        markdown: 'Hello **world** [1](#s1)',
        sources: new Map([['s1', 'Source 1']]),
        label: 'Model output',
      });
      expect(prose.element.querySelector('p')).toBe(firstPara);

      const firstPress = vi.fn();
      const secondPress = vi.fn();
      const menu = createMenu(scope, {
        label: 'Thread actions',
        items: [{ label: 'Rename', onPress: firstPress }],
      });
      const menuBtn = menu.element.querySelector('button')!;
      menu.update({
        label: 'Thread actions',
        items: [{ label: 'Rename', onPress: secondPress }],
      });
      expect(menu.element.querySelector('button')).toBe(menuBtn);
      expect(menuBtn.textContent).toBe('Rename');
      menuBtn.click();
      expect(firstPress).not.toHaveBeenCalled();
      expect(secondPress).toHaveBeenCalledOnce();

      const readout = createReadout({
        items: [{ icon: 'clock', title: 'Elapsed', text: '1.2 s' }],
      });
      const readoutItem = readout.element.querySelector('.pool-readout')!;
      const readoutIcon = readoutItem.querySelector('svg')!;
      readout.update({
        items: [{ icon: 'clock', title: 'Elapsed', text: '1.8 s' }],
      });
      expect(readout.element.querySelector('.pool-readout')).toBe(readoutItem);
      expect(readoutItem.querySelector('svg')).toBe(readoutIcon);
      expect(readoutItem.textContent).toBe('1.8 s');

      vi.useFakeTimers();
      try {
        vi.setSystemTime(new Date('2026-12-04T00:00:00Z'));
        const thinking = createThinkingDisclosure(scope, {
          summary: 'Thinking',
          text: 'step one',
          streaming: true,
          since: Date.now(),
          status: (s) => `${s} s`,
        });
        const region = thinking.element.querySelector('.pool-thinking')!;
        const textNode = region.firstChild!;
        vi.advanceTimersByTime(1100);
        expect(region.firstChild).toBe(textNode);
      } finally {
        vi.useRealTimers();
      }

      const drawer = document.createElement('aside');
      drawer.className = 'pool-drawer pool-drawer-start';
      const content = document.createElement('p');
      const ws = createWorkspace(scope, {
        bar: document.createElement('nav'),
        start: drawer,
        startOpen: false,
        children: content,
      });
      const main = ws.element.querySelector('main')!;
      await Promise.resolve();
      const rectSpy = vi.spyOn(main, 'getBoundingClientRect');
      content.textContent = 'streamed token';
      await Promise.resolve();
      expect(rectSpy).not.toHaveBeenCalled();
      drawer.toggleAttribute('hidden', true);
      await Promise.resolve();
      expect(rectSpy).toHaveBeenCalled();

      // A delayed native `close` event from an internal close must not tear down a reopened Dialog.
      const onDialogClose = vi.fn();
      const dialogHandle = createDialog(scope, {
        title: 'Confirm route',
        open: true,
        onClose: onDialogClose,
        closeLabel: 'Close',
        children: Text({ children: 'Dialog content' }),
      });
      document.body.appendChild(dialogHandle.element);
      await Promise.resolve();
      // Simulate Chromium's async `close` task (happy-dom fires `close` synchronously).
      const nativeDialog = dialogHandle.element as HTMLDialogElement;
      nativeDialog.close = () => {
        nativeDialog.removeAttribute('open');
      };
      dialogHandle.update({
        title: 'Confirm route',
        open: false,
        onClose: onDialogClose,
        closeLabel: 'Close',
        children: Text({ children: 'Dialog content' }),
      });
      dialogHandle.update({
        title: 'Confirm route',
        open: true,
        onClose: onDialogClose,
        closeLabel: 'Close',
        children: Text({ children: 'Dialog content' }),
      });
      nativeDialog.dispatchEvent(new Event('close'));
      expect(nativeDialog.querySelector('.pool-dialog-body')?.textContent).toBe('Dialog content');
      expect(onDialogClose).not.toHaveBeenCalled();
      nativeDialog.dispatchEvent(new Event('close'));
      expect(onDialogClose).toHaveBeenCalledOnce();
    } finally {
      scope.dispose();
    }
  });
});
