/** Presentation and keyboard behavior used by Poolday's controls. Zero and X use RD (self/ui/rd-components.js). */
export const BUTTON_VARIANT_CLASS = Object.freeze({
  primary: 'btn-primary',
  secondary: '',
  quiet: 'btn-ghost'
});

export const INPUT_GROUP_CLASS = 'pool-input pool-glass pool-glass-focus pool-activity-edge pool-focus-within pool-input-group';
export const NOTICE_BODY_CLASS = 'pool-well pool-row pool-row-between pool-gap-sm';

export function toneClass(tone = 'neutral') {
  return !tone || tone === 'neutral' ? '' : `pool-tone-${tone}`;
}

export function shouldSubmitComposer({ key = '', shiftKey = false, isComposing = false }) {
  return key === 'Enter' && !shiftKey && !isComposing;
}
