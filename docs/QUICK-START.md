# Reploid network quick start

Use an available prepared model through the ordinary conversation workspace.
Discovery, contribution and disclosure are separate actions. This guide describes
that workflow; it is not a claim that full physical-device acceptance passes.

For the names and code boundaries, see [concepts and glossary](glossary.md).

## Open Reploid

Open [replo.id](https://replo.id/), or run the current checkout locally:

```sh
npm install
npm start
```

Open `http://localhost:8000`. The requester needs a browser and connectivity to
eligible participants. WebGPU and model storage are needed on a contributing
browser that executes model layers, not merely to request a peer answer.
Cloud-provider keys are not a prerequisite for prepared peer execution.

## Ask through prepared capacity

1. Open the page. It joins the configured public mesh and discovers participants
   without a Join button, invitation, manual room setup or selecting individual
   computers.
2. Type your question and press Send once. There is no required model pick,
   approval dialog, charge or budget step. Before you send, the composer names
   the computer kind and the model, and says the answering computer can read
   your prompt. Send authorizes that attempt's messages, attached text and
   derived model data to verified eligible executors for the model shown. With
   network answers on (the default in Settings), the first Send records a stored
   contributor permission and later Sends it covers reuse it; turning network
   answers off stops new remote disclosures. Send authorizes no local
   contribution, candidate evaluation or adoption.
3. Watch the answer stream into its originating conversation. Using an already
   prepared remote path requires no requester weights. Preparation on
   contributors is separate from the requester’s conversation.

Choosing a model is optional:

- **Automatic choice.** With no pick, the page chooses an available model and
  the shown default follows availability as computers come and go. The model
  shown before Send, the model named on the answer and the model that served
  it are the same.
- **Explicit pick.** A model you pick stays pinned, including across a reload
  and for new threads. When nothing serves it, the page says so, keeps the
  draft and sends to no other model; wait or pick another model yourself.

If nothing eligible is ready, the draft stays intact. The browser's automatic download setting governs local preparation within its allowance. A failed route keeps the selected model and audience.

## Conversations and recovery

Start other conversations independently. Selecting or closing one does not stop
another. Stop cancels the identified attempt and waits for execution settlement;
it does not promise immediate termination of submitted GPU work.

Keep completed and partial answers after a failure. Explicit retry creates a new
attempt with fresh permissions and admission checks. Interrupted GPU state is
not assumed to survive contributor disconnection, reload or replacement.

## Your computer

Open **Computers → This computer** to see what the device can offer right now.
**Answer requests** and **Share model files** are on by default. With a compatible
model ready, the device can answer while the page is open. With verified files
available, it can supply those files to another computer. Turn off either activity
independently, or choose **Pause all**. The browser remembers the choice when you return.

The page keeps four things apart. A switch that is on is your saved choice. **Downloaded here**
lists the models stored on the device. The first line says what the device answers with right
now, or why it answers nothing (no downloaded model, the public network off, or a browser that
cannot run models). File sharing is named separately and never reads as answering.

With a contribution switch on, Reploid starts with the first downloaded model in catalog order.
**Change model** picks another one until the page reloads. **Suggested** marks a model that no
visible computer serves; a suggestion starts nothing until you choose it. Choosing a model that
is not downloaded shows its size and sharing choices before anything is stored.

**Settings → Storage** controls automatic model downloads. Turning those downloads
off leaves already cached models available under your serving and sharing choices.

## What the evidence establishes

Partition execution and selective acquisition are implemented. Retained physical
runs establish cooperative execution under their exact model, package and
allocation limits. They do not establish universal numerical parity, factual
accuracy, independent operators or dependable public availability.

See the current integration and evidence (private roadmap),
[technical conversation diagrams](open-mesh-architecture.md#technical-diagrams)
and [acceptance contract](chat-mvp.md). Browser and native participants use the
same library contracts; their host support is qualified separately.

## Other supported workflows

- [Zero/X substrate and provider compatibility setup](zero-x-quick-start.md):
  Direct / Proxy / Doppler wizard, Genesis levels and VFS experimentation.
- [Scoped helpers, private peers and tool improvement](work-collaboration.md):
  optional private invitations, candidate delivery, protected evaluation,
  explicit adoption and rollback.
- [Typed decisions and scoring](doppler-choice-scoring.md): model judgments are
  data; authoritative permissions remain deterministic application controls.
