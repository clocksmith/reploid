# Poolday web settings

Use the [web settings contract](../apps/poolday/config/web-settings.js) to look up a choice by ID. Each entry names its owner, value type, default, scope, persistence, primary location, mirrors, and any migration of older records. The owner's existing storage key and format keep returning visitors’ choices intact. Settings, Mesh, and Chat use the same labels and options.

## Which decision applies

Read the explicit choice for the current scope. If it is absent, use the product default. Project availability from the current recipient, device, and deployment. An unavailable choice retains its requested value and has a reason. The acquisition owner checks the automatic download setting and the device allowance before fetching. Prompt disclosure, search and spending each retain their own permission.

| Scope | Example | Lifetime |
| --- | --- | --- |
| Browser profile | Appearance, Show technical details, answer priority, automatic downloads, cached contributions, per-answer credit cap | Survives reload and applies across tabs on the same origin. Signing in does not copy these settings to another device. |
| Network or recipient | Network answers, web search | Network choices apply in their room. Search permission follows the selected service. A change of recipient or credentials requires a new choice. |
| Computer | Local name and block | Stored in this browser for the computer identity. An unverified block can cover just its connection. |
| Conversation | Audience and app context | Stored on the thread. Edits apply to future messages. A remembered model choice seeds a new thread. |
| Draft or answer | File acquisition options, per-answer search | An edit stages the choice. Manual acquisitions use the reviewed limits. One-time authorization at Send expires with that attempt. |

The default composer chooses an eligible model without requiring a pick.
Model, adapter and computer overrides belong in the optional Answer on
controls; changing their presentation does not change a saved choice.
Keep the selected model, recipients and any applicable charge visible
before Send. Answer priority is an optional preference over
[eligible routes](poolday/participation-identity-routing.md#answer-priority-across-route-types),
not permission to use a different recipient or to spend.

Settings → Appearance → Show technical details opens the technical sections for model identities, answer receipts, computer identifiers and the bundled engine. A display change never grants permission to run a model or share a file. Changes, Examples and Experiments open at `/improve`, `/examples` and `/experiments`.

## Owner boundaries

- Mesh owns contribution controls. Settings mirrors file sharing. A preference can be on while the cache is empty or discovery is paused. The display distinguishes that from an active offer.
- Chat resolves an automatic model among eligible candidates. A pinned model or named audience stays restricted if a provider disappears. Ordering only ranks eligible computers. Older picks that name an adapter without its build identity require the person to select the build again.
- Settings → Storage owns the automatic download switch. Manual acquisition shows the model and size or allowance before confirmation. Changing file-sharing or compute preferences leaves the download preference intact.
- Settings → Advanced offers **Search Wikipedia** when no search extension is configured. The switch shows who receives the current message before you enable it. Its choice persists across reloads.
- The MCP token lives in memory. A verified desktop pairing can survive a browser restart. The connection to a private Node server uses tab session storage. The host owns enrollment, guest grants, balances, and credit quotes.
- Sign-in, pairing, creating an invite, changing a conversation name, deleting a download, and importing data are explicit owner actions. Deployment capabilities and past receipts are facts about the system.
