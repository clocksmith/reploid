# Poolday web settings

Use the [web settings contract](../apps/poolday/config/web-settings.js) to look up a choice by ID. Each entry names its owner, value type, default, scope, persistence, primary location, mirrors, and any migration of older records. The owner's existing storage key and format keep returning visitors’ choices intact. Settings, Computers, and Chat use the same labels and options.

## Which decision applies

Read the explicit choice for the current scope. If it is absent, use the product default. Project availability from the current recipient, device, and deployment. An unavailable choice retains its requested value and has a reason. A preference never substitutes for permission to disclose a prompt, download bytes, or spend credits. The responsible host checks those permissions when work starts.

| Scope | Example | Lifetime |
| --- | --- | --- |
| Browser profile | Appearance, answer priority, cached contributions, per-answer credit cap | Survives reload and applies across tabs on the same origin. Signing in does not copy these settings to another device. |
| Network or recipient | Network answers, web search | Network choices apply in their room. Search permission follows the selected service. A change of recipient or credentials requires a new choice. |
| Computer | Local name and block | Stored in this browser for the computer identity. An unverified block can cover just its connection. |
| Conversation | Audience and app context | Stored on the thread. Edits apply to future messages. A remembered model choice seeds a new thread. |
| Draft or answer | File acquisition options, per-answer search | An edit stages the choice. Downloads require confirmation, and one-time authorization at Send expires with that attempt. |

## Owner boundaries

- Computers owns contribution controls. Settings mirrors file sharing. A preference can be on while the cache is empty or discovery is paused. The display distinguishes that from an active offer.
- Chat resolves an automatic model among eligible candidates. A pinned model or named audience stays restricted if a provider disappears. Ordering only ranks eligible computers. Older picks that name an adapter without its build identity require the person to select the build again.
- Storage shows the model and size or allowance before acquisition. Accepted downloads and their accounting outlive the form that requested them.
- The MCP token lives in memory. A verified desktop pairing can survive a browser restart. The connection to a private native host uses tab session storage. The host owns enrollment, guest grants, balances, and credit quotes.
- Sign-in, pairing, creating an invite, changing a conversation name, deleting a download, and importing data are explicit owner actions. Deployment capabilities and past receipts are facts about the system.
