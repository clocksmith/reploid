# Poolday web settings
The live navigation uses Settings at `/?view=settings`, Computers at `/?view=computers`, and Chat at `/`. Use the workspace links to retain the current room. The web settings contract in [web-settings.js](../apps/poolday/config/web-settings.js) owns static defaults, choice IDs, scope, and named surfaces. Storage keys are unchanged. Capability checks project what can be changed now; dispatch, authorization, and spending remain with their host owners.

| Setting | Default and choices | Location and gate |
| --- | --- | --- |
| Appearance | System; Light or Dark | Settings → Appearance. Browser-wide. |
| Answer ordering | Balanced; Faster or More reliable | Settings → When several computers can answer. Requires network answers and a route-preference port. Orders eligible computers only. |
| Allow network answers | On; Off persists per network | Settings → Advanced. Off stops automatic network permission; a specific Send may still request approval. Existing revocations and corrupt permission storage are not reset. |
| Web search | Off; On after a recipient is available | Settings → Advanced. Changing the MCP server turns search off again. A configured server receives the question; built-in search retains its per-answer control. |
| Search server | URL, optional tool, optional tab-only token | Settings → Advanced → Search server (MCP). The token is not a persisted preference. |
| Public network | On; Off | Computers → Public network. Off pauses discovery; it does not delete the separate contribution preferences. |
| Answer requests | On; Off | Computers → Contribute this computer. Only offers actual compute when prerequisites are ready, including a cached model. |
| Share model files | On; Off | Settings → Storage and Computers → Contribute this computer read one preference. No cache means no offer. |
| Help peers connect | On; Off | Computers → Contribute this computer. Forwards introductions, not prompts or model files. |
| File-sharing model, mode, allowance | Eligible catalog model; Already downloaded by default, Download within a limit, or Download the full model; budget in MiB | Settings → Storage → Download options. Draft fields; active sharing locks model and mode, and a reserved allowance cannot be edited. Acquisition requires separate confirmation. |
| Answer on | Automatic until explicitly picked; This device, Contributors, and other eligible locations when offered; catalog model and supported adapter | Chat composer → Answer on. Actual choices depend on cache, runtime, model type, and peers. Explicit picks are not silently widened; downloading a new model requires confirmation. |
| Where it runs | Conversation policy; This device, One computer, Let it choose, and staged choices where supported | Chat composer → Who can read it? Model and host constraints decide eligibility. Apply affects new messages. |
| Who may run it | Conversation policy; Only your devices on or off | Same privacy dialog; requires a paired desktop and a network route. |
| Data protection | Standard is the only enabled protection on the ordinary browser profile | Same privacy dialog. Unsupported protections are unavailable, not fallback targets. |
| Application context | On, 16 words; Off or 16 / 32 / 64 words | Chat → message receipt → Details → Context, where editable. Per conversation. |
| Conversation name | Automatic until renamed | Chat → Threads. Per conversation. |
| Computer local name and block | No nickname; not blocked | Computers → Public network → peer → Preferences, where the page supplies the port. Naming needs a known identity; blocking changes local request eligibility. |
| Desktop pairing | Unpaired | Computers → Your computers. Pairing link, or desktop ID, pairing code, optional name and room. Setup, not a global preference. |
| Private host connection | Disconnected until configured | Computers → Your computers. Host address and pairing secret; actual enrollment and use are host-owned. |
| Guest limits | 24 hours, 10 requests, 256 output tokens per request | Computers → Your computers → guest invite, when allowed by the host. Set when issuing a link; an issued link can be revoked. |
| Spending cap | No paid answers without a cap | Settings → Credits, only when the deployment offers a credits account and it is ready. Save a per-answer credit cap or clear it. |

Model acquisition, removing downloads, importing/exporting data, sign-in, top-ups, enrolling a computer, and running experiments are actions, not default preferences. Specialized job and experiment parameters belong to those forms, not global settings. No Flutter settings are covered here.
