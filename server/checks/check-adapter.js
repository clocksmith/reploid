/** Observed adapter identity shared by native and browser evidence checks. */
export const SOFTWARE = /swift[\s-]*shader|llvmpipe|lavapipe|softpipe|software[\s-]*(rasteri[sz]er|render|adapter|device)|basic[\s-]*render|\bwarp\b/i;
export const GPU_FIELDS = ['vendor', 'architecture', 'device', 'description'];
export const named = value => typeof value === 'string' && value.trim() !== '';

/** Whether an adapter's own words say it is a real GPU: it is not a fallback, names a maker and itself, and no software renderer. */
export const isPhysicalGpu = (adapter, fallback) => fallback === false && named(adapter?.vendor) && (named(adapter.device) || named(adapter.description))
  && !SOFTWARE.test(GPU_FIELDS.map(field => adapter[field]).join(' '));
