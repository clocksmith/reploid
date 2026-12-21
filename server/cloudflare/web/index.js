/**
 * @fileoverview reploid-web's Worker entry: the handler alone, since workerd takes each named export of a Worker's
 * main module as an entrypoint (tests/unit/worker-entries.test.js). The site itself is site.js.
 */
import { handleSiteRequest } from './site.js';

export default { fetch: handleSiteRequest };
