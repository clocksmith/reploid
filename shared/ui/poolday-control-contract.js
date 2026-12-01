const BUTTON_VARIANT_CLASS = Object.freeze({
  primary: "btn-primary",
  secondary: "",
  quiet: "btn-ghost"
});
const INPUT_GROUP_CLASS = "pool-input pool-glass pool-glass-focus pool-activity-edge pool-focus-within pool-input-group";
const NOTICE_BODY_CLASS = "pool-well pool-row pool-row-between pool-gap-sm";
function toneClass(tone = "neutral") {
  return !tone || tone === "neutral" ? "" : `pool-tone-${tone}`;
}
function shouldSubmitComposer(event) {
  return event.key === "Enter" && !event.shiftKey && !event.isComposing;
}
export {
  BUTTON_VARIANT_CLASS,
  INPUT_GROUP_CLASS,
  NOTICE_BODY_CLASS,
  shouldSubmitComposer,
  toneClass
};
