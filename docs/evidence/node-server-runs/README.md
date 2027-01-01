# Node server runs

Dated runs of the [Node server](../../native-participant.json), newest first, as they were written at the time. Each says
what it did and did not show; none qualifies a release. Runs without a cloud are in
[independence runs](../independence-runs/README.md).

## The web page showed the first text of an answer after 10 instead of 27 s when the Linux part of a split 27B read a long prompt in larger groups, 2027-01-01

**Two computers held one part each of the 27B, and a person's side was played in the real web page. With the two longest prompts, the page needed 59 to 63% less time to show the first text when the Linux computer read them in groups of 16 tokens instead of 4. The answers were the same, and
the rest of each answer took as long as before.** The rule with its 14 checks was fixed beforehand, and all 14 held. There was one run and no repeat.

The run below had measured the Linux part alone. Here Windows AMD held the first part (word table and layer 0) and Linux the second (layers 1 to 63). The page was opened four times, with Linux set to 4, 16, 16 and 4, and each time the same four questions were asked in one conversation. Nothing
else was changed between the four. Each cell shows the two sessions with that size, and each saving compares sessions of the same half. The time counts from pressing Send.

| Prompt | First text, 4 at a time | First text, 16 at a time | Less time | Whole answer, 4 at a time | Whole answer, 16 at a time |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 71 tokens | 6.82 / 6.42 s | 3.08 / 3.09 s | 51.9 to 54.9% | 11.23 / 10.54 s | 7.22 / 7.28 s |
| 119 tokens | 8.90 / 9.25 s | 3.66 / 3.73 s | 58.9 to 59.6% | 26.15 / 26.53 s | 20.94 / 20.86 s |
| 236 tokens | 17.08 / 17.06 s | 6.90 / 6.99 s | 59.1 to 59.6% | 34.39 / 34.33 s | 24.07 / 24.36 s |
| 362 tokens | 26.68 / 26.77 s | 9.88 / 10.13 s | 62.2 to 63.0% | 30.58 / 30.78 s | 14.02 / 13.93 s |

- **Which rows count.** The rule asked for at least 25% less time in all four comparisons at 236 and 362 tokens. The two shorter prompts did not count, because they come right after the start of the Linux program.
- **Steady.** The two sessions with groups of 4 differed by 0.1% at 236 tokens and 0.3% at 362. The rule allowed 15%.
- **Where the time went.** For 362 tokens Linux needed 23.6 and 23.8 s for its part of the prompt with groups of 4, and 7.0 and 7.2 s with 16. Windows AMD read in groups of 4 throughout and needed about 2 s.
- **The rest of the answer.** Counting from 1 to 25 took another 17.1 to 17.4 s after the first text, and the short answer 3.8 to 4.4 s, with both settings.
- **Two settings as shipped were compared, not the group size alone.** For this model and prompt groups of up to 4 tokens, `dopplerx` 0.3.1 computes the FFN gate and up projections with a fused kernel that processes one token row per workgroup. Groups of 8 and 16 take the separate path. This was
  found in the code; its share of the time was not measured.
- **The answers.** All 16 were the known ones. The same two computer names stood under each of them, although the Linux program was started anew for every session.
- **What the page said.** Each time it first named the missing second part. In one session it said "All 2 stages are ready. Waiting for them to connect…" for 2.0 s, in the other three it went from "Stage 2 of 2 is preparing…" straight to the offer. The wrong sentence "No eligible computer found",
  seen in the page run below, did not appear. That was the first look at its correction `b7aa07a22` on real computers.
- **The computers.** Linux, Vulkan, AMD RDNA 3; Windows, Direct3D 12, AMD. GPU buffers peaked at 13.52 GiB on Linux and 2.58 GiB on Windows AMD. Free memory never fell below 90.66 and 1.54 GiB. The kernel log of the Linux computer, read 2.4 times a second, showed no new line, and the event log of
  Windows no display reset. All programs ended with exit code 0, and none was left.
- **The Linux computer did more than its part.** The supplier, the room, the page's server and the browser ran there too, as separate processes. Chrome had no graphics chip.

**Limits**

- One model, one division (plan `default`), one run of 19 minutes, a longest prompt of 362 tokens, and one question at a time in a private room.
- **Nothing here is about memory that only several computers have together.** The Linux computer held 63 of the 64 layers and could hold the whole model.
- Not tested: groups of more than 16 tokens, other groups than 4 on Windows AMD, larger parts on Windows, Windows Intel, and the public site.
- **No default was changed.** Without `--prefill-token-chunk-size` the limit for the 27B is still 256 tokens. The entry below says what is known about such long groups.
- Both servers ran with the experimental option `--send-follow-ups`, Windows AMD also with `--gpu-keep-awake`. They were the same in all four sessions.
- Before anything was prepared on the Windows computer, the check for other programs stopped once, because it had found a permanent helper of ours. It now lets exactly that program through. No program of the test had been started, so this does not count as an attempt.
- The page tried to reach `www.gstatic.com` and the project's own relay service. The test browser could not look up any outside name, so neither was reached.
- Rehearsals with the real page and a stand-in for the model came before the run, all on the Linux computer.

**Reproduction pins and private evidence digests (Pack 52)**

- Reploid `345ca77a8464c1b6b1771cb628bf39cd6c5244ca` with the `dopplerx` 0.3.1 it names, `webgpu` 0.6.2.
- Model `qwen-3-8-27b-text-q4k-ef16-af32`, manifest SHA-256 `74ea5e226e688388f8e4575d8c795c6132a5f2006046763305c6932321141972`, plan `default` with SHA-256 `a000b91dd404ff328a0deaa2f5e3ff89b5c73c9a93001d1870c145df4fdd882c`.
- 125-file manifest SHA-256 `a4441d08d3191eb2254864f35b8dc64e701e05055a95e8e3ae90a2f25563cba0`, test kit `6e4cd43f784544d7607744bded08c732b69d94bb98e860b4fd2af175398d52ea`.
- The raw files stay private. Left out here: the address in the home network, the name of the room, the identities of the participants and the names of the computers.

## The Linux computer read long prompts for its part of the 27B in about 70% less time with 16 tokens at a time instead of 4, 2027-01-01

**A part of a split model reads a prompt in groups of tokens. In groups of 16 the Linux computer needed 71 to 72% less time for long prompts than in groups of 4, and in groups of 8 about 63% less. The answers were the same, token for token.** The
measured part was layers 1 to 63 of the 27B, which had read in groups of 4 in the run below. The rule was fixed beforehand, and all 19 checks held. There was one run and no repeat.

One process after the other opened both parts on this one computer and read the same prompts, with the groups in the order 4, 8, 16, 16, 8, 4. Each cell shows the two processes with that size, and each saving compares processes of the same half.

| Prompt | 4 at a time | 8 at a time | 16 at a time | Less time with 8 | Less time with 16 |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 32 tokens | 2.06 / 2.04 s | 1.15 / 1.15 s | 0.77 / 0.79 s | 43.4 to 44.1% | 61.4 to 62.9% |
| 71 tokens | 4.46 / 4.60 s | 1.75 / 1.75 s | 1.47 / 1.48 s | 60.9 to 61.9% | 67.0 to 67.8% |
| 119 tokens | 7.66 / 7.66 s | 2.87 / 2.88 s | 2.35 / 2.25 s | 62.4 to 62.6% | 69.4 to 70.7% |
| 236 tokens | 15.28 / 15.19 s | 5.69 / 5.67 s | 4.21 / 4.26 s | 62.7 to 62.8% | 72.0 to 72.5% |
| 362 tokens | 23.26 / 23.11 s | 8.61 / 8.57 s | 6.46 / 6.62 s | 62.9 to 63.0% | 71.4 to 72.2% |

- **The prompts.** Those with 71 to 362 tokens are the four questions of the conversation below. In every process all four answers were word for word the ones the page had shown there. The 32 tokens were made up.
- **Steady.** The two processes with groups of 4 differed by about 0.6% at 236 and 362 tokens. The rule allowed 10%.
- **Less to hand over.** For 362 tokens the program gave the GPU 55,976 pieces of work with groups of 4, 34,061 with 8 and 17,190 with 16.
- **Fewer groups are not the whole reason.** With the four questions a group of 8 took less time than a group of 4, about 190 instead of 255 ms, although it needed more pieces. With the 32 made-up tokens it took more, 288 ms. The cause was not investigated.
- **Answers themselves came no faster.** Each further token took a median of 134 to 136 ms in this part with every size.
- **Pieces of GPU work stayed short.** Before the timed prompts, each process ran the same work with every single piece timed. The longest took 388.6 ms with groups of 4, 426.0 ms with 8 and 318.5 ms with 16, with a limit of 500 ms. The first of these fell into a
  pause of 390.3 ms of the program itself. The other two were answer steps, which do not depend on the group size.
- **The computer.** Linux, Vulkan, AMD RDNA 3. Free memory never fell below 88.38 GiB, and the GPU buffers peaked at 16.09 GiB in every process. The kernel log, read about twice a second, showed no new line. Other work on the computer was paused by agreement; its load was not recorded.

**Limits**

- One computer, one model, one division (plan `default`), one run of 12 minutes. Nothing was sent over a network, and no web page took part.
- Nothing here says how much sooner a person sees an answer from a split. The run above measured that with two computers.
- Nothing here is about the GPUs of the two Windows computers.
- The longest prompt had 362 tokens. Groups of more than 16 tokens were not tested.
- **The normal setting has not changed, and it is 256.** Without `--prefill-token-chunk-size` a computer with a part of the 27B reads up to 256 tokens at once. In the two runs below, the Linux and the Windows AMD computer were set to 4. The Windows Intel computer had no such
  setting, and its prompts there had at most 236 tokens. On 2026-10-14 a group of 256 tokens hung the Intel GPU of another Linux computer, with a smaller model and an older version of Doppler. We have no test of such long groups with many layers of the 27B.

**Reproduction pins and private evidence digests (Pack 51)**

- Reploid `a073b62ba4af80c9ab8ea0b8c136dc98b1247d4f` with the `dopplerx` 0.3.1 it names, `webgpu` 0.6.2.
- Model `qwen-3-8-27b-text-q4k-ef16-af32`, manifest SHA-256 `74ea5e226e688388f8e4575d8c795c6132a5f2006046763305c6932321141972`, plan `default` with SHA-256 `a000b91dd404ff328a0deaa2f5e3ff89b5c73c9a93001d1870c145df4fdd882c`.
- 20-file manifest SHA-256 `be95df377728c18b7687dfe01685055795ac518b800e15df3c5ea6a7c0ff9d7a`, test kit `0b21b11a0ee5c5a8a2212d376db32ba3ba7c0e6e81ffb7331de639ece9c1fca5`, watcher of the kernel log `4e90ce614d8e1e6ec9e6c7e2f7a55947b38a02c5aa7bb53bdc8ef1e4f53bfe84`.
- The raw files stay private, because they contain folder names of the computer. Left out here: those names.

## The web page named the missing part of a split 27B and kept a conversation going with another computer after one Node server was killed, 2027-01-01

**Two computers held one part each of the 27B, and a person's side was played in the real web page. The page said which part was missing, offered the split once both were ready, and showed right answers. Then the Node server with the first part was killed in the middle of an
answer. After 9 s the page ended that answer and said which connection was lost. Another computer fetched the same part from nothing, and Retry and one more question were answered in the same conversation, each after the page had asked for permission.** The checks were fixed before the session, and all 17 held. There was one session and no repeat.

| Step | What happened |
| --- | --- |
| Before the start | Only `manifest.json` and an empty piece cache on both Windows computers. Linux read its part from a complete copy on its own disk |
| Windows Intel started with the first part (word table and layer 0) | The page heard from it within 5 s and said that the model was being prepared |
| Windows Intel ready after 11 min 44 s | The page said "No computer found for stage 2 of 2 of Qwen 3.8 27B." Only then was Linux started with the second part (layers 1 to 63) |
| Linux ready after 48 s | The page said "Qwen 3.8 27B is ready split across 2 computers." It changed nothing until "Use split model" was pressed |
| First question | "21 times 15 is 315, and the capital of Italy is Rome.", word for word the answer the whole model had given on 2026-12-29 |
| Count from 1 to 25 | All 25 numbers in order and nothing else |
| The process on Windows Intel was killed during a second count, after "1, 2, 3" | The page ended the answer 9.0 s later, kept the text and said "Connection to stage 1 of 2 lost. Partial answer unverified." and "No computer found for stage 1 of 2 of Qwen 3.8 27B." It sent nothing again by itself |
| Windows AMD started 23 s after the kill, with an identity of its own | The page said "Stage 1 of 2 is preparing…". The computer fetched the same part from the supplier and was ready after 10 min 43 s |
| Retry in the same conversation | The page asked "Approve replacement computer?" and named both recipients. After "Allow once": all 25 numbers in order and nothing else |
| The first question once more | The page asked "Send to another computer?", without speaking of a loss. After "Allow once": the same right answer |
| Supplier | 2,108 confirmed transfers with 5,536,515,608 bytes. That is exactly what both caches held at the end: the same 1,054 pieces each, 1,051 of them weights |
| Shutdown | All remaining programs ended with exit code 0 within 1 s. No process was left and there was no new crash report |

- **The page names the computers.** The two answers before the kill stand with the names of the Intel and the Linux computer, the two after it with those of the AMD and the Linux computer. The saved conversation holds four questions and five attempts: completed, completed, failed, completed, completed.
- **Linux went on.** It stayed ready from its first ready state until it was stopped, and had settled the interrupted question 10.5 s after the kill.
- **Chrome reached both Windows computers directly**, without a relay and without a change to browser or firewall. It was an unmodified Chrome without a graphics chip, on the Linux computer.
- **The Linux computer did more than its part.** The supplier, the room, the page's server and the browser ran there too, as separate processes.
- **GPUs.** Linux used Vulkan, both Windows computers Direct3D 12. The GPU buffers peaked at 13.52 GiB on Linux, 2.69 GiB on Intel and 2.58 GiB on AMD, and nothing was refused. The kernel log of the Linux computer showed no new line during the session.
- **Memory.** Free memory never fell below 80.47 GiB on Linux, 5.81 GiB on Intel and 2.04 GiB on AMD.
- **A test of the Linux GPU came first.** An answer step of the second part is one piece of GPU work for 63 layers, and a piece that runs for seconds can make the driver reset the GPU. In 644 steps of both parts on that one computer the longest piece took 336.6 ms, with a limit of 500 ms. That computer was not quiet then.

**Limits**

- **Nothing here is about memory that only several computers have together.** The Linux computer held 63 of the 64 layers and could hold the whole model. The run of 2026-12-30 with plan `three`, further below, is about that.
- Nothing here is a speed claim. The completed answers took 14, 35, 38 and 32 s on the page, and the first text appeared after 8 to 28 s.
- One model, one division named by the operator, one session in a private room, three computers in one home network, one killed Node server, the one with the first part. Its computer kept running.
- The interrupted answer is lost. Retry asks the whole question again.
- Not tested: the public site, a browser on another computer, computers of other people, the loss of the second part, the failure of a whole computer, and a lost network connection.
- For about 2 s after both parts were ready, the page said "No eligible computer found for Qwen 3.8 27B." before it offered the split. That flaw of the page was corrected afterwards in `b7aa07a22`. In the newer page run above, the sentence did not appear.
- The page tried to reach two outside hosts, `www.gstatic.com` and the project's own relay service. The test browser could not look up any outside name, so neither was reached. The Node programs had a guard against every `fetch` to an address outside the private network, and it had nothing to refuse. WebRTC in the Node programs could still ask a public server for its own address. That carries no model data, and the guard does not cover it.
- A first launch stopped by itself before the session, because its check for leftover programs had found a helper of the runner. No program of the test had been started and no piece of the model had been fetched, so it does not count as an attempt.
- Rehearsals with the real page and a stand-in for the model came before the session. They turned up two faults of the page, which were corrected first: a conversation could not go on after a part had moved to another computer, and the page called the model unavailable although the split was ready.
- The Windows program that was stopped properly was stopped by a small helper that raises the normal stop signal inside it.

**Reproduction pins and private evidence digests (Pack 50)**

- Reploid `9a4603c5bd540e7ba08183098027a304c02f14f0` with the `dopplerx` 0.3.1 it names, `webgpu` 0.6.2.
- Model `qwen-3-8-27b-text-q4k-ef16-af32`, manifest SHA-256 `74ea5e226e688388f8e4575d8c795c6132a5f2006046763305c6932321141972`, plan `default` with SHA-256 `a000b91dd404ff328a0deaa2f5e3ff89b5c73c9a93001d1870c145df4fdd882c`.
- 73-file manifest SHA-256 `7b587da66f35f662abf99e15a057fc4964391466c2ee9d058d1ba671315784cd`, test kit `4bc222af01b577a8b6744ab8abf9aed03c7e6497d4d992359772091b82a5e326`, test of the Linux GPU `d97445c4a5f33b123f9759582192d98a558eea25c620c4a0536603f6f1e3ced5`.
- The raw files stay private. Left out here: the address in the home network, the name of the room, the identities of the participants and the names of the computers.

## Three computers divided the 27B among themselves and went on after one Node server was killed in the middle of an answer, 2027-01-01

**Three computers started without any data of the 27B, and nobody told them which part to take. They took the three parts by themselves, fetched only their own part from a supplier of ours and answered together. Then the Node server on one of them was killed in the middle of an
answer. That question ended after 10 s with a message that named the missing part. The same computer came back, took its part again and fetched nothing twice, and the other two did not have to start again.** The checks were fixed before the session, and all of them held. There was one session and no repeat.

| Step | What happened |
| --- | --- |
| Before the start | Only `manifest.json` and an empty piece cache on each computer. All commands said `--plan three --stage auto`, and none named a part |
| Windows Intel and Windows AMD started | Until Linux started 29 and 27 s later, both waited and fetched nothing, because two computers could not hold three parts within their limits |
| Linux started | Within 6 s all three had begun: Linux with layers 0 to 13, Intel with 14 to 44, AMD with 45 to 63 |
| Ready | Linux after 3 min 22 s, AMD after 21 min 16 s, Intel after 34 min 8 s, all counted from the start of Linux |
| First question | "21 times 15 is 315, and the capital of Italy is Rome.", word for word the answer the whole model had given on 2026-12-29 |
| Count from 1 to 25 | All 25 numbers in order and nothing else |
| The process on the AMD computer was killed during a second count, after "1, 2, 3" | The question ended 10.2 s later with exit code 1: "A contributor disconnected. The attempt was interrupted; remote cleanup is not confirmed. Stage 2 is missing; stages 0 and 1 are ready." |
| A question asked without the AMD computer | Ended after 45 s with "No ready provider", the same sentence about stage 2, exit code 1 and no text |
| The AMD computer started again with the same command | It took layers 45 to 63 again, was ready after 31 s and fetched nothing |
| The same count, asked again | All 25 numbers in order and nothing else |
| Supplier | 5,521 confirmed transfers with 17,021,620,196 bytes. That is exactly what the three caches held at the end: 1,872, 1,954 and 1,695 pieces |
| Shutdown | All remaining programs ended with exit code 0 within 4 s. No process was left and there was no new crash report |

- **The other two went on.** The Linux and the Intel computer stayed ready from their first ready state until they were stopped. Both had settled the interrupted question about 10 s after the kill, and their GPU buffers were back at the level before it.
- **The pieces fit together.** The three caches covered all 5,515 pieces of the model. Only the three tokenizer pieces were on more than one computer.
- **A few pieces were requested twice.** Besides the confirmed bytes, the supplier had set aside 9,863,168 bytes (0.06%) for transfers that broke off while the parts were first being fetched. The kill and the return added nothing. This fits the limit of a file channel, which is replaced by a new one after 4 GiB: the piece on its way is then requested again, and each of the three computers passed that limit once. For the Intel computer the supplier's log shows the step at the calculated point. For the other two it is worked out from the sizes. The logs do not name the reason, or how much of those pieces had already been sent.
- **The Linux computer did more than its part.** The supplier, the room and the program that asked ran there too, as separate processes. Its own part therefore came over a local connection, the other two over the home network.
- **GPUs.** Linux used Vulkan, both Windows computers Direct3D 12. The GPU buffers peaked at 5.22 GiB on Linux, 6.37 GiB on Intel and 4.54 GiB on AMD, and nothing was refused. There was no timeout or reset of the Linux GPU.
- **Memory.** Free memory never fell below 94.2 GiB on Linux, 3.15 GiB on Intel and 2.98 GiB on AMD.
- **No model data from outside.** A guard on all computers would have refused every `fetch` to an address outside the private network. It had nothing to refuse. The connections were made without a relay.

**Limits**

- The operator limited the piece cache of each computer (6, 7 and 5 GiB), and with these limits only one division was possible. The computers worked it out themselves, but they had no choice between several.
- Nothing here is about memory that only several computers have together. This Linux computer could hold the whole model. The run of 2026-12-30 with the same plan, further below, is about that.
- Nothing here is a speed claim. The times until ready depend on this network and compare clocks that differed by about 0.2 s.
- One model, one division, three computers in one home network, one session, one killed Node server, and the same computer came back. It had kept running.
- The interrupted answer is lost. Nothing takes it over, and the question has to be asked again.
- Not tested: another computer as the replacement, a lost network connection, the failure of a whole computer, the loss of the first or the middle part, the loss of the supplier, computers of other people, and the browser page.
- The journey NET-04 as a whole stays "not shown".
- The rule replaced a sealed first version that was never run. Practice on single computers came before it and turned up three faults, which were corrected before the session: in waiting for the supplier's file list, in stopping a program that is still loading, and in freeing a killed server's transfer places.
- The Windows programs that were stopped properly were stopped by a small helper that raises the normal stop signal inside them.
- WebRTC could still ask a public server for its own address. That carries no model data, and the guard does not cover it.

**Reproduction pins and private evidence digests (Pack 49)**

- Reploid `2606c445de8bd52ae164dd7518cc2c2e65808773` with the `dopplerx` 0.3.1 it names, `webgpu` 0.6.2.
- Model `qwen-3-8-27b-text-q4k-ef16-af32`, manifest SHA-256 `74ea5e226e688388f8e4575d8c795c6132a5f2006046763305c6932321141972`, plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- 39-file manifest SHA-256 `02069e6f114f0bbfce76182cd2c82dc6b3674a9933d14209fcde15c1e92b96df`, test kit `5b7cc82eac31fe6b511e7e99eebb102825743181b18a1964757dab72c223500b`.
- The parts, pieces, bytes, answers and times above were recounted from the raw logs by a second script.

## A computer left a split model and came back, then the Node server on the other one was killed and replaced, 2026-12-31

**Two Windows computers each held one part of a small model. One left and returned: it found its old part again and fetched nothing twice. Then the Node server on the other one was killed without warning: a new participant that had never seen the model took over exactly
the missing part, and the computer that stayed did not have to start again.** While a part was missing, questions ended with an error and without a wrong or half answer. The checks were fixed before the session, and all of them held. There was one session and no repeat.

| Step | What happened |
| --- | --- |
| Before each first start | Only `manifest.json` and an empty piece cache, also for the new participant. All commands said `--stage auto`, and none named a part |
| Both started | The AMD computer took layers 1 to 12 and was ready after 79 s, the Intel computer took layers 13 to 24 and was ready after 110 s |
| The AMD computer was stopped properly | The Intel computer stayed ready and took the split model off its list within a second |
| A question without the AMD computer | Ended after 46 s with "No ready provider", exit code 1 and no text |
| The AMD computer started again with the same command | It took layers 1 to 12 again, was ready after 9 s and fetched nothing |
| The process on the Intel computer was killed | The AMD computer stayed ready and took the split model off its list after 18 s |
| A question asked 8 s after the kill | Ended after 10 s with "A contributor has no available prepared capacity", exit code 1 and no text |
| A new participant with empty folders started | It took layers 13 to 24 and was ready after 100 s |
| Two questions in each of the three phases with both parts | The count from 1 to 10 was exact all three times. "Paris is the capital city of France, located on the banks of the Seine River." came all three times |
| Supplier | 600 transfers with 879,001,024 bytes, which is exactly what the three caches held afterwards: 198 pieces on the AMD computer, 201 each for the Intel computer and the new participant |
| Shutdown | The returned computer, the new participant and the supplier ended with exit code 0 within 2 s, and so had the AMD computer before its return. No process was left and there was no new crash report |

- **The replacement was not a third machine.** The new participant ran on the same Intel computer as the killed server, with a new identity and its own empty folders. It was new to the model and to the room, not to the hardware.
- **A killed server is noticed later than a proper leave.** For 18 s the AMD computer still listed the split model. A question in that time ended with a message about missing capacity instead of "No ready provider".
- **Who did what.** A Linux computer supplied the pieces and asked the questions, without using its GPU. The two Windows computers did the work, each with Direct3D 12 on its own GPU. Every answered question is recorded as settled without a
  failure on the computers that ran it.
- **The model.** Qwen 3.5 0.8B for text only, 433,879,200 bytes, cut after layer 12 of 24, as in the session below. The configuration again came from the operator with `--model-config`.
- **No model data from outside.** A guard on all computers would have refused every `fetch` to an address outside the private network. It had nothing to refuse. The connections were made without a relay.
- **Memory.** Free memory never fell below 10.70 GiB on the Intel computer and 7.33 GiB on the AMD computer.

**Limits**

- One small model that would also fit on one computer, two parts, two computers in one home network, one session. Nothing here is a speed claim. The times until ready compare two clocks that differed by about 0.3 s.
- One proper leave and one killed Node server, both while no question was running. Both computers kept running.
- Not tested: leaving in the middle of an answer, a third machine as the replacement, a large model, more than two parts, the failure of a whole computer, a lost network connection, the loss of the supplier, and the browser page.
- The journey NET-04 as a whole stays "not shown".
- The rule was fixed after practice runs on a single computer without a GPU. A practice run and a review led to changes in the checks, not in the questions or time limits.
- The Windows programs were stopped by a small helper that raises the normal stop signal inside them.
- WebRTC could still ask a public server for its own address. That carries no model data, and the guard does not cover it.

**Reproduction pins and private evidence digests (Pack 48)**

- Reploid `57aed2887f3454c4302fb1039b0bddad56c57a60` with the `dopplerx` 0.3.1 it names, `webgpu` 0.6.2.
- Model `qwen-3-5-0-8b-text-q4k-af32`, plan `sha256:53e8b3ec87f0e6c09c4f9b6d15f57faea08fe176502e87b234ffe4dbb345fb83`.
- 34-file manifest SHA-256 `5b357ca4ef1fac8751404f516b05b63fed0f9a3e9b8605f35c59cccca2d9de19`, test kit `d7ee1f5385b2b68b91dc99d763cc046fc06f82266c8b9ac12d1968f242f2544f`.

## Two computers divided a small model between themselves without being told who takes which part, 2026-12-31

**Two Windows computers with different GPUs each started with the same command and only the description of a small model. They took different parts by themselves, fetched only the pieces of their own part from a third computer, and answered three
questions together.** The checks were fixed before the session, and all of them held. There was one session and no repeat.

| Step | What happened |
| --- | --- |
| Before the start | On both computers only `manifest.json` and an empty piece cache. Both commands said `--stage auto`, and neither named a part |
| The first computer alone, 76 s | It waited without a part, without an error and with an empty cache. A question asked in that time ended with "No ready provider" and exit code 1 |
| The second computer joined | The AMD computer took layers 1 to 12, the Intel computer layers 13 to 24. Both kept their part |
| Pieces | 198 on the AMD computer and 201 on the Intel computer, exactly the expected ones. 38 were on both. Together they are all 361 pieces of the model |
| Supplier | 399 transfers with 586,000,000 bytes, which is exactly what the two caches held afterwards |
| Ready | The AMD computer 79 s and the Intel computer 108 s after the second one had started |
| Question A, count from 1 to 40 | Exactly 1 to 40 |
| Question B, the capital of France | "Paris is the capital city of France, located on the banks of the Seine River." |
| Question C, count from 1 to 10 | Exactly 1 to 10 |
| Shutdown | Both computers and the supplier ended with exit code 0 within 2 s. No process was left and there was no new crash report |

- **Who did what.** A Linux computer supplied the pieces and asked the questions, without using its GPU. The two Windows computers did the work, each with Direct3D 12 on its own GPU. The same three requests are recorded as settled without a
  failure on both.
- **The model.** Qwen 3.5 0.8B for text only, 433,879,200 bytes, cut after layer 12 of 24. Both parts need the word table, so 35 pieces belong to both. Each computer also fetched the 3 pieces of the tokenizer.
- **The configuration came from the operator.** Both computers got it as a file with `--model-config`, and `manifest.json` was in place before the start. This was not a model picked from the catalog without a configuration of its own.
- **The Doppler version is newer than the one Reploid uses today.** The session used the published `dopplerx` 0.3.1. Reploid still pins 0.3.0, which cannot say in advance which piece belongs to which part of this model.
- **No model data from outside.** A guard on all computers would have refused every `fetch` to an address outside the private network. It had nothing to refuse. The connections were made without a relay.
- **Memory.** Free memory never fell below 10.69 GiB on the Intel computer and 7.37 GiB on the AMD computer.

**Limits**

- One small model that would also fit on one computer, two parts, two computers in one home network, one session. Nothing here is a speed claim.
- Not tested: a large model, more than two parts, a computer that leaves or joins later, a transfer of a part that is interrupted, and the browser page.
- The journey NET-04 as a whole stays "not shown".
- The rule was fixed after two practice runs on a single computer without a GPU. They led to changes in the checks, not in the questions or time limits.
- The Windows programs were stopped by a small helper that raises the normal stop signal inside them.
- WebRTC could still ask a public server for its own address. That carries no model data, and the guard does not cover it.

**Reproduction pins and private evidence digests (Pack 47)**

- Reploid `882d44dc60e0a11b6b9c54e229a1358d394ecb04`, `dopplerx` 0.3.1 from npm (integrity `sha512-A97KupwYu42DMLNT9QmONSd/0co6PSr4wKxO66IMLrzvh68h9fMZfltOtEVQh4GjtS7XJYPV0xenaNK3qwKFcA==`), `webgpu` 0.6.2.
- Model `qwen-3-5-0-8b-text-q4k-af32`, plan `sha256:53e8b3ec87f0e6c09c4f9b6d15f57faea08fe176502e87b234ffe4dbb345fb83`.
- 36-file manifest SHA-256 `5165377c4fdb34b663a1ceb94b2f85948e47fd24a2174c9cbdf2ed7cb50b73e0`, test kit `c0317dc4c1fbb4f62ab913ff0727ec94b7cecb869f6e4b0cee99b0b7ed5900cd`.

## A model transfer survived a lost supplier and a damaged piece, 2026-12-31

**A Windows computer lost its supplier in the middle of the 0.8B transfer and kept what it had verified. It did not run the incomplete model. Started again later, it replaced a piece we had damaged and got the rest from
a second supplier. After that it started once more with no supplier at all and answered.** The twelve checks were fixed before the session, and all twelve held. There was one session and no repeat.

| Step | What happened |
| --- | --- |
| Supplier 1 stopped after 36 pieces | The receiver named the failed source in its log and ended by itself with exit code 1 after 30.4 s, never ready |
| What was left | 2 complete files with the expected SHA-256 and a partial third one with 4 intact pieces of 16 |
| Start without any supplier | Ended by itself with exit code 1 after 17.8 s, never ready. The folder stayed byte for byte the same |
| One byte changed in the partial file | 3 intact pieces remained |
| Supplier 2, with a new identity | 3 pieces reused, 242 fetched (1,008,336,544 bytes), the damaged one among them, all from supplier 2. The 2 complete files were not asked for again |
| Files afterwards | 20 of 20 with the expected size and SHA-256 |
| Question A, count from 1 to 40 | Exactly 1 to 40 |
| Start with no supplier running | No transfer, Direct3D 12 on the computer's own GPU, folder unchanged |
| Question B, the capital of France | "The capital of France is Paris, located on the banks of the Seine River." |
| Question C, count from 1 to 10 | Exactly 1 to 10 |
| Shutdown | Supplier 2 and the receiver ended with exit code 0 within 4 s. No process was left and there was no new crash report |

- **Who did what.** The receiver was the Windows Intel computer. The Windows AMD computer ran both suppliers, one after the other, and asked the questions, without using its GPU. The two suppliers had different identities but
  were the same computer.
- **The receiver does not go on with another supplier by itself.** It ends and has to be started again. In normal use, without the guard of this test, it would turn to the pinned public download instead.
- **No model data from outside.** The guard refused every `fetch` to an address outside the private network. It refused the attempts to reach the public download in the first two starts, which is what ended them. Later it had
  nothing to refuse. `manifest.json` always comes from the copy inside Reploid.
- **The cache was new at every start**, so the pieces that were reused came from the model folder and the damaged one could not come from an old cache.
- **Memory.** The receiver never had less than 8.67 GiB free.

**Limits**

- One small model, one interruption, one damaged byte, two computers in one home network, one session. Nothing here is a speed claim.
- The supplier was stopped in the normal way. A power cut, a broken network or a receiver that is itself interrupted while writing were not tested.
- Automatic placement of split-model parts was not tested. The journey NET-04 stays "not shown".
- The Windows programs were stopped by a small helper that raises the normal stop signal inside them.
- WebRTC could still ask a public server for its own address. That carries no model data, and the guard does not cover it.
- The misleading message "identity verification failed … This operation was aborted" from the next entry appeared again, 15 times at the suppliers and 5 times at the asker. It was corrected after this session in
  `93941f718`; the correction was not part of the test.

**Reproduction pins and private evidence digests (Pack 46)**

- Reploid `08ea468d144681ce5a2fefd3f2dc0a0cdcadf674`, Doppler `465771022223dd159ac639737db35fa710940767`, `webgpu` 0.6.2. Node 26.15.1 on Windows, 22.22.1 on Linux.
- 45-file manifest SHA-256 `b683ffcaae03ec5885243592726a81bddcc76f2c1c3ade0357628780579d2d73`, test kit `dd8ab86d535a79cb42c4f2a492edd82bff88c9ad0e20a7fb72eb6e5bf3100e96`.

## One computer gave another the 0.8B model files, and the second one answered, 2026-12-31

**A Windows computer with an empty model folder got the whole Qwen 3.5 0.8B from a Linux computer in the same private room, loaded it on its own GPU and answered.** It was then stopped in the middle of an
answer, answered again and shut down cleanly. The nine checks were fixed before the session, and all nine held. There was one session and no repeat.

| Step | What happened |
| --- | --- |
| Control without a supplier | The server refused to fetch from outside, ended by itself with exit code 1 after 18 s and left one file of 0 bytes |
| Transfer | 277 pieces, 1,155,137,184 bytes, all from the one supplier, in 203 s |
| Files afterwards | 20 of 20 with the expected size and SHA-256 |
| Loading | Direct3D 12 on the computer's own GPU, ready 7.5 s after the last piece |
| Question A, count from 1 to 40 | Exactly 1 to 40 |
| Question B, the same, stopped after "6" | "Request cancelled", exit code 1, 38 ms after the interrupt |
| The server after the stop | 4.4 s after the interrupt it was listed as ready, with one free slot and no waiting job |
| Question C, the capital of France | "The capital of France is Paris, located on the banks of the Seine River." |
| Shutdown | Both servers ended with exit code 0, after 2.8 s and 0.03 s. No process was left and there was no new crash report |

- **No model data from outside.** A guard in the supplier, the receiver and the asker refused every `fetch` to an address outside the private network. In the main session it had nothing to refuse. `manifest.json`
  (213,030 bytes) is not in the transfer: it always comes from the copy inside Reploid.
- **Who did what.** The Linux computer gave the files and asked the questions. It did not use its GPU. It is not the Linux computer of the next entry.
- **Memory.** The Windows computer never had less than 8.78 GiB free.

**Limits**

- One small model, one transfer, two computers in one home network, one session. The 203 s are no speed claim.
- A transfer that is interrupted and resumed, a supplier that leaves, and automatic placement were not tested. The journey NET-04 stays "not shown".
- The Windows server was stopped by a small helper that raises the normal stop signal inside the program.
- WebRTC could still ask a public server for its own address. That carries no model data, and the guard does not cover it.
- The programs often printed "identity verification failed … This operation was aborted": 31 times at the supplier and 5 times at the asker. No identity
  proof failed here. According to the code, these programs keep looking for parts of split models on connected computers. A server with a whole model does not offer that connection and closes it, which
  cancels the check that had just begun. The message is misleading and still has to be corrected.

**Reproduction pins and private evidence digests (Pack 45)**

- Reploid `4046595f8235803e108ddf307b01008850ee8f50`, Doppler `465771022223dd159ac639737db35fa710940767`, `webgpu` 0.6.2. Node 26.15.1 on Windows, 22.22.1 on Linux.
- 33-file manifest SHA-256 `a12bf9e2fe0f564cdbae18a2e1064eca5a6460baa54ea99e5120b18ed635ba2e`, test kit `f6c2d5a9c67289b71a1915739fc32490fa9c38433d5128d1a04f56480b3dca2e`.

## Fewer checks by Dawn made the 27B split 6 to 13% quicker per token, 2026-12-31

**With `--gpu-fewer-polls` on the two Windows servers, the three computers took 1.25 to 1.34 s per token, without it 1.41 to 1.47 s.** In the three pairs a token took 91.2%, 93.9% and 87.2% of the
time without the option. The rule, fixed before the first session, asked for at most 97% in every pair and at most 95% in the middle one. These are the limits of the Doe test below, unchanged.

All three servers ran Dawn in every session. The Linux server never got the option. The entry below explains what it does.

| Session | Time per token | Median | Linux / Intel / AMD part | Steps with a garbage collection of 200 ms or more, Intel / AMD | CPU time, Intel / AMD | Lowest free memory, Intel / AMD |
| --- | ---: | ---: | --- | --- | --- | --- |
| 1 without | 1,470 ms | 1,230 ms | 455 / 604 / 395 ms | 13 / 12 | 226 / 144 s | 3.47 / 3.53 GiB |
| 2 with | 1,341 ms | 1,160 ms | 453 / 539 / 334 ms | 0 / 0 | 196 / 125 s | 3.48 / 3.97 GiB |
| 3 with | 1,322 ms | 1,188 ms | 456 / 526 / 323 ms | 1 / 0 | 199 / 125 s | 3.64 / 4.00 GiB |
| 4 without | 1,408 ms | 1,178 ms | 449 / 612 / 331 ms | 15 / 15 | 230 / 143 s | 3.50 / 3.63 GiB |
| 5 without | 1,433 ms | 1,205 ms | 451 / 612 / 354 ms | 15 / 14 | 231 / 141 s | 3.51 / 3.64 GiB |
| 6 with | 1,250 ms | 1,152 ms | 449 / 477 / 307 ms | 1 / 0 | 204 / 119 s | 3.66 / 4.06 GiB |

- **The pairs** are sessions 1 and 2, 4 and 3, 5 and 6. Each session loaded the model fresh, answered one uncounted question and then counted from 1 to 40. All six answers were identical and
  correct. The times cover the 149 tokens after the first one.
- **Fewer long pauses, not a quicker typical step.** Without the option, 22 to 26 of the 149 steps in each session had a garbage collection of 200 ms or more on a Windows server, with it 0 or 1.
  The median step changed by between 6% less and 1% more.
- **The unchanged part stayed the same.** The Linux part took 449 to 456 ms in all six sessions.

**Limits**

- One model, one plan, one short prompt, three pairs and these two Windows GPUs. This is no statistical claim.
- The size of the gain is uncertain. The slowest session with the option took 95% of the time of the quickest one without it.
- The option stays experimental and off by default. Making it the default needs longer use, more models and more computers.
- The Doe test below ran at another time. The two tests do not show which of the two ways is quicker.

**Reproduction pins and private evidence digests (Pack 44)**

- Reploid `8c36db6219b4e950f00affc162234bfcf072f734`, Doppler `465771022223dd159ac639737db35fa710940767`, `webgpu` 0.6.2, Direct3D 12 on Windows and Vulkan on Linux.
- Plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- 108-file manifest SHA-256 `69c487db351e525f510628548d9972bccf48d7d399ea042291c488ef2118f6f2`, test kit `acbf542e95eeae4a3bda809a120e3373f78edd0def38f3f73e7c18f1106584db`.
- The times per token, the pairs and the share of slow steps were recomputed from the raw step logs by a second script.

## Fewer checks by Dawn made single 27B parts 16 to 22% quicker on two Windows computers, 2026-12-31

**Dawn's long pauses come from the way its Node module waits for the GPU, and a small change in how it waits removed them.** Each Windows computer ran only its own part of the 27B, not the split.
The output was identical to Dawn's to the bit in all runs.

**The cause.** While a GPU wait is pending, `webgpu` 0.6.2 checks for the result without a break. For every check it makes a new JavaScript function and hands it to `setImmediate`. On a Linux
computer with a software GPU, a short script without Reploid or Doppler counted about 370,000 checks per second. The main thread was 96 to 97% busy, and Node ran 40 to 43 full garbage collections
during 40 waits of about 50 ms.

**Three ways to wait, same Dawn.** As shipped; "spin", at most one check every 0.1 ms without sleeping; and "timer", like spin for 5 ms and then one check per 1 ms timer. Nine runs per
computer in three blocks, each block with every way once in a changing order, 60 timed steps per run.

| | Dawn as shipped | Spin | Timer |
| --- | ---: | ---: | ---: |
| Intel, stage 1: mean step | 382 to 402 ms | 316 to 324 ms | 331 to 334 ms |
| Intel: share of Dawn's time in the three blocks | - | 82.7%, 84.3%, 78.4% | 84.5%, 86.6%, 83.0% |
| Intel: collections of 50 ms or more per run | 5, 5, 7 | 0, 0, 0 | 0, 0, 0 |
| Intel: CPU time per step | 394 to 417 ms | 295 to 320 ms | 83 to 84 ms |
| AMD, stage 2: mean step | 262 to 264 ms | 216 to 217 ms | 227 ms |
| AMD: share of Dawn's time in the three blocks | - | 82.7%, 82.0%, 82.5% | 86.5%, 86.0%, 86.4% |
| AMD: collections of 50 ms or more per run | 6, 6, 6 | 0, 0, 1 | 0, 0, 0 |
| AMD: CPU time per step | 329 to 341 ms | 227 to 233 ms | 33 to 38 ms |

- **The rule, fixed before any run on Windows:** a way helps if it takes at most 95% of Dawn's time in all three blocks with identical output. Both did. The one with the larger savings was to be
  built, and that is spin. It saved 67.7 ms per step on Intel and 46.0 ms on AMD, the middle value of the three blocks.
- **The typical step did not get faster.** Dawn's median step was 310 to 321 ms on Intel and 216 to 218 ms on AMD, spin's 318 to 327 and 215 to 216 ms. The gain is the missing long pauses.
- **Why not the timer:** it leaves the processor almost free, but Windows woke the 1 ms timer after 12 to 13 ms on average. That cost about 10 ms per step.

Spin is now an option of the Node server, `--gpu-fewer-polls`. It is experimental and off by default.

**Limits**

- One model, one part per computer with made-up inputs and the pauses of the real split, two Windows GPUs. The entry above tests the option in the full split.
- These runs used a small wrapper around Dawn with the same method, not the option itself.
- The processor still stays busy during GPU waits. A repair inside Dawn's module could avoid that too.

**Reproduction pins and private evidence digests (Pack 43)**

- Reploid `d7d7f23c45f72eb1e551648210d1b017f7205d6a`, Doppler `465771022223dd159ac639737db35fa710940767`, `webgpu` 0.6.2, Node 26.15.1, Direct3D 12. The count of checks per second used Node 22.22.1.
- Plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- 103-file manifest SHA-256 `e9274da3957915cfeabc791438b7675c8bf29efdbb5c5744ccbde2c6d564f633`, test kit `d3d3de1e2f7bbf013c15795a411e19d5d1f7df1de21b1e6b0b1ef878a9fefb08`.
- The step times, shares and collections were recomputed from the raw files by a second script.

## Doe on the two Windows computers made the 27B split 10 to 18% quicker per token than Dawn, 2026-12-31

**With Doe the three computers took 1.21 to 1.23 s per token, with Dawn 1.36 to 1.51 s.** In the three pairs Doe took 81.9%, 88.1% and 89.5% of Dawn's time. The rule, fixed before
the first of these sessions, asked for at most 97% in every pair and at most 95% in the middle one.

Both are WebGPU engines for the Node server. Dawn is the default. Doe is passed with `--gpu-module`. Only the two Windows servers changed engine. The Linux server always ran Dawn.

| Session | Time per token | Median | Linux / Intel / AMD part | Steps with a garbage collection of 200 ms or more, Intel / AMD | CPU time, Intel / AMD | Lowest free memory, Intel / AMD |
| --- | ---: | ---: | --- | --- | --- | --- |
| 1 Dawn | 1,505 ms | 1,236 ms | 461 / 628 / 400 ms | 16 / 12 | 228 / 149 s | 3.46 / 3.59 GiB |
| 2 Doe | 1,232 ms | 1,130 ms | 456 / 454 / 306 ms | 0 / 0 | 132 / 74 s | 5.45 / 5.70 GiB |
| 3 Doe | 1,223 ms | 1,126 ms | 457 / 459 / 291 ms | 0 / 0 | 138 / 76 s | 5.52 / 5.55 GiB |
| 4 Dawn | 1,387 ms | 1,178 ms | 456 / 573 / 343 ms | 14 / 14 | 231 / 142 s | 3.53 / 3.64 GiB |
| 5 Dawn | 1,356 ms | 1,151 ms | 456 / 554 / 331 ms | 14 / 13 | 226 / 141 s | 3.50 / 3.62 GiB |
| 6 Doe | 1,214 ms | 1,131 ms | 446 / 439 / 312 ms | 0 / 0 | 142 / 73 s | 5.71 / 5.74 GiB |

- **The pairs** are sessions 1 and 2, 4 and 3, 5 and 6. Each session loaded the model fresh, answered one uncounted question and then counted from 1 to 40. All six answers were identical and
  correct. The times cover the 149 tokens after the first one.
- **Most of the gain is in Dawn's slow steps.** With Dawn, 25 to 27 of the 149 steps in each session had a garbage collection of 200 ms or more on a Windows server. Those steps took
  about 2.0 to 2.2 s, the others 1.21 to 1.36 s. With Doe there were none. The median step improved less, by 2 to 9%.
- **The unchanged part stayed the same.** The Linux part took 446 to 461 ms in all six sessions.

**The single parts, measured first.** Each Windows computer ran only its own part, with pauses as in the split, three times with each engine. The split test was to run only if both savings
together reached 140 ms per step.

| Part | Dawn | Doe | Saved in the middle pair |
| --- | --- | --- | ---: |
| Intel, stage 1 | 387 to 416 ms | 304 to 307 ms | 106.1 ms |
| AMD, stage 2, first try, not as planned | 225 to 250 ms | 213 to 214 ms | 28.2 ms |
| AMD, stage 2, corrected | 252 to 265 ms | 209 to 210 ms | 53.1 ms |

The first AMD try did not follow its own rule: the test script read back the scores of all words in every step, which the real split does not do. With it, the sum was 134.4 ms and the split test
would not have run. The one repeat was declared final before it started, and gave 159.2 ms.

**Limits**

- One model, one plan, one short prompt, three pairs and these two Windows GPUs. This is no statistical claim.
- **The size of the gain is uncertain.** Pair 1 is the largest because the first Dawn session was the slowest, with one step of 4.8 s.
- The limit of 97% and 95% replaced an earlier outline (at most 90% in both of two pairs). It was changed after the single-part results and before the first session of the split.
- On AMD, Doe's results were not bit for bit those of Dawn. In the single-part test the largest difference was 0.0028 with values up to 28, and the best word was the same in all eight steps
  compared. On Intel they were identical.
- It does not show that Doe is ready to be the default. That needs longer use, more models and more computers.

**Reproduction pins and private evidence digests (Pack 41)**

- Split: Reploid `b0586d49613c26880955b9c8c7a14efc9044534e`. Single parts: Reploid `d7d7f23c45f72eb1e551648210d1b017f7205d6a`. Both: Doppler `465771022223dd159ac639737db35fa710940767`, `webgpu` 0.6.2, Doe from Fawn `8b88ed687` (archive SHA-256 `bba6bce2104425705add64307cc032a8c446c5887897097ecf70037ea58265ba`), Direct3D 12, JavaScript runtime, its shader cache on disk off.
- Plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- Manifests SHA-256: split `d1e0996a82156902de24d0417d2583989920fb84b0ed3463cfea6136698d28f2`, single parts `77d34e01be67450c1eac8821aa25dba8d96b3d89cd20861070dcc55a5c1a8624`, AMD repeat `1cdc8f9760506453557cd4d878aaec0fd219960ac6db07af05710d17f749e041`.
- The times per token, the pairs and the share of slow steps were recomputed from the raw step logs by a second script.

## Reploid said which stage of the three-computer 27B split was missing, 2026-12-31

**With one of the three computers absent, `peers` and `ask` named the missing stage. After that computer was back, a new request was answered correctly.** The run below this one had
shown that both messages left the missing stage out. Pack 42 repeated that situation with the version that names it. The six steps and their pass conditions were fixed beforehand.

The setup was `split 27b --plan three` under the same GPU limits as below: stage 0 on Linux, stage 1 on Windows Intel and stage 2 on Windows AMD. The question was always
"What is 17 + 25? Reply with only the number."

| Step | What was done | What Reploid said |
| ---: | --- | --- |
| 1 | Only Linux and Intel were started. | `peers`: "stage 2 is missing; stages 0 and 1 are ready." `ask` gave up after 46 s with exit code 1 and the same words. |
| 2 | The AMD server was started and was ready after 22 s. | `peers` first listed stage 2 as loading, and nothing as missing once it was ready. |
| 3 | The question was asked. | "42", after 24 s |
| 4 | The Intel server was stopped by force while nobody was asking. | After 24 s `peers` said "stage 1 is missing; stages 0 and 2 are ready." `ask` gave up after 46 s with the same words. |
| 5 | The Intel server was started again and was ready after 80 s. | All ten `peers` calls that started before then listed stage 1 as loading, none as missing. After that, nothing was reported. |
| 6 | The question was asked again. | "42", after 23 s, as a new attempt with its own ID |

The GPU buffers peaked at 5.27, 6.35 and 4.54 GiB, and nothing was refused. Lowest available memory was 6.71 GiB on Linux, 3.72 GiB on Intel and 3.75 GiB on AMD.

**What this means for NET-02.** Its three conditions in the [journeys](../../critical-user-journeys.json) have now each been shown on these three computers: the first two in the run below, the
third here. Between the two commits, no server code that loads or runs a model changed.

**Limits**

- **A lost server is not noticed at once.** Two `peers` calls in the first 17 s after the forced stop still listed all three computers as ready.
- "Missing" means that no computer seen in the room describes that stage. It does not say why.
- Only the Node server's `peers` and `ask` name the stage. The web page does not.
- One run, one model, one plan and one short question. Only Node servers were stopped. The failure of a whole computer or of the network was not tested.

**Reproduction pins and private evidence digests (Pack 42)**

- Reploid `b0586d49613c26880955b9c8c7a14efc9044534e`, Doppler `465771022223dd159ac639737db35fa710940767`, plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- 32-file manifest SHA-256 `3c85e2445313c95809469c331f94fa9f8984a0e3343803fef95617414102b3f5`, rule SHA-256 `8eb868a87989ccc37430b313ad948bb986c543e9c34b9aa9c50a5962e12a9ee3`, analyzer SHA-256 `68755881ad6e6a2c077c369c5496f0b341fb598953a4022fc40f6761efc37e76`.

## Three computers answered with the 27B that none of them could load alone within its GPU limit, 2026-12-30

**Each computer alone refused the dense 27B at its GPU memory limit. Together, under the same limits, the three answered both counted questions
correctly.** When the AMD server was stopped in the middle of an answer, that request failed with an error and the other two servers freed what they had used for it.
After only the AMD server was started again, the same question was answered in full as a new request.

Pack 40 checked behavior, not speed. The limits, questions and pass conditions were fixed beforehand.

**Each computer alone:** `serve 27b` with a complete, checked copy of the model and an owner policy that sets the GPU limit.

| Computer | GPU limit | Layers loaded | Loading stopped at | Next piece | Available before / lowest |
| --- | ---: | ---: | ---: | ---: | ---: |
| Linux | 8 GiB | 26 of 64 | 7.98 GiB | 47.8 MiB | 13.57 / 4.00 GiB |
| Windows Intel | 8 GiB | 26 of 64 | 7.98 GiB | 47.8 MiB | 12.61 / 2.23 GiB |
| Windows AMD | 6 GiB | 16 of 64 | 5.97 GiB | 47.8 MiB | 8.49 / 1.79 GiB |

All three stopped with "GPU memory budget exceeded", and each server exited by itself with code 1.

**The three together:** `split 27b --plan three`, with layers 0 to 13 on Linux, 14 to 44 on Windows Intel and 45 to 63 on Windows AMD, over Wi-Fi in a private room.
The GPU buffers peaked at 5.29, 6.37 and 4.54 GiB, and nothing was refused. After one uncounted warm-up came two questions:

- 21 times 15 and the capital of Italy: "21 times 15 is 315, and the capital of Italy is Rome." The whole model had given the same answer on 2026-12-29.
- Count from 1 to 25: all 25 numbers in order and nothing else.

**One server lost:** the count was asked again, and the AMD server was stopped by force after the first visible text.

| After the stop | What happened |
| ---: | --- |
| 5.7 s | The AMD computer had its available memory back. |
| 18.7 s | On both other servers the GPU buffers were back at the level before the question. |
| 19.0 s | The request ended: "A contributor disconnected. The attempt was interrupted; remote cleanup is not confirmed." |

- **Without the AMD server,** `peers` listed the other two as "stage-ready" and nothing as ready. A new question was refused after 46 s with "No ready provider".
- **With the AMD server started again,** `peers` listed all three as ready and the count was answered in full.
- **After the final stop,** available memory on each computer was within 0.5 GiB of its level before launch.

**Limits**

- **Part one is about these GPU limits.** It does not say that a computer cannot run the model with a higher limit, on the CPU or from disk. The Linux computer can, as the entry below shows.
- **The interrupted answer is lost.** Nothing takes it over. The question has to be asked again.
- **This version did not name the missing stage.** `peers` listed the stages that were there, and the refusal said only that no provider was ready. The run above shows the version that names it.
- **The lost server cannot confirm its own cleanup.** The Linux server therefore recorded that request as `cleanup-failed`, although its own GPU buffers were freed.
- One run, two counted questions, one model and one way to lose a part: its Node server was stopped by force. The failure of a whole computer or of the network was not tested.
- It is slow: counting to 25 took 144 s, and 150 s after the restart.

**Reproduction pins and private evidence digests (Pack 40)**

- Reploid `d7d7f23c45f72eb1e551648210d1b017f7205d6a`, Doppler `465771022223dd159ac639737db35fa710940767`. Model manifest SHA-256 `74ea5e226e688388f8e4575d8c795c6132a5f2006046763305c6932321141972`, plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- 47-file manifest SHA-256 `12469693d55cb1ac010af71048e086e01d7361f06aed7991ea4fca16ff442133`, rule SHA-256 `a643d93f7fbcd29dbd106ce5bc0ba67f2099dde430a17aa611daea30dd851042`, runner SHA-256 `6462e161dc3e331c88f17c33fb15601d7fac951d88bd35ea9952514bbfae2d61`, staging script SHA-256 `90198d798c7cdd76ca9af36dcb46df09c62cc583cb52238c5301a59f1294a122`, analyzer SHA-256 `8f6ebc5932fa2674f7fd8ee63f5086cf47076442c128d1aef30eb3cef45263fe`.
- A first try at the Windows part stopped before any server started, because the file check found four incomplete model files. They had been copied from a folder that holds only one stage.
- The load refusals, the peaks and the times after the stop were recomputed from the raw logs by a second script.

## Three computers answered faster with the 27B than the Linux computer alone, which was short of memory, 2026-12-30

**On one prompt, the split took 1.39 and 1.47 s per token, and the Linux computer alone took 3.94 and 5.03 s.** That is 37% of the solo time in the
first pair of runs and 28% in the second. **It holds only for this computer while it also serves its other models.** With 17.7 GiB available on
2026-12-29, the same computer took 0.9 to 1.0 s per token alone in two short answers, and 3.6 and 5.3 s in the next two.

Pack 39 ran the dense 27B four times in the order split, solo, solo, split. Each run loaded the model fresh and answered one uncounted
warm-up first. The split was that of Pack 38 below: Linux, Windows Intel and Windows AMD over Wi-Fi, on Doppler `465771022`. Solo was
`llama-server` with 40 layers on the GPU of the same Linux computer. The figures cover the first 128 tokens of the answer.

| Run | Available before | Lowest available | First token | Time per token | Token 128 after |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1, split | 13.65 GiB | 7.27 GiB | 27.8 s | 1,472 ms | 215 s |
| 2, solo | 13.95 GiB | 3.85 GiB | 63.9 s | 3,938 ms | 564 s |
| 3, solo | 14.03 GiB | 3.22 GiB | 51.7 s | 5,030 ms | 691 s |
| 4, split | 13.93 GiB | 7.42 GiB | 26.3 s | 1,388 ms | 203 s |

**The rule fixed beforehand** called the split faster if it took at most 80% of the solo time per token in both pairs. It replaces an earlier rule,
which wanted a solo time for this prompt before any paired test. That time did not exist, because Pack 36b below stopped first.

**Why solo is slow here:** the 16.6 GB model file does not fit in the memory that is left, so `llama-server` read 5.8 GB from disk for every token.
The split keeps each computer's part in memory.

**The second pair is less certain than the first.** Another program started on the Linux computer near the end of run 2. It read about 14 GB from the disk in the
27 minutes that followed, which covers all of run 3. That may be part of why run 3 was slower than run 2. It was still running during run 4.

**Limits**

- **This compares two complete setups on this hardware.** One is Reploid with Doppler on three computers, the other is `llama-server` on one. The engine, the
  model files and the number of computers all differ, so it does not show what splitting alone changes.
- **One prompt and two runs per side.** All four results are in the table. That is too few for a statistical claim.
- **The shader caches were not treated alike.** The split started with an empty cache on the Linux computer in both runs, and `llama-server` kept its own. Both sides
  answered an uncounted warm-up first.
- The answers differ between the two sides, because the quantizations differ. Within each side both runs gave the same text.

**Reproduction pins and private evidence digests (Pack 39)**

- Reploid `d7d7f23c45f72eb1e551648210d1b017f7205d6a`, Doppler `465771022223dd159ac639737db35fa710940767`, llama.cpp b13358. Model files and plan as in the two entries below.
- 51-file manifest SHA-256 `6ef6cea44f0a139fcf5041a7cf6f3520ff6b6385a56f6ac622b7fd5689904420`, rule SHA-256 `66f024351e4c10f9bc71ea49346565f7e870540af820b2443dee7f6813705696`, runner SHA-256 `03f26ee69e09afe50184f2ac94a0611ddb5f2c0078d632c9985b34d42c2ecb10`, solo script SHA-256 `c8383dc265411f6592e107fd37d2f9a7e3e2e2fc52bce92b694ffe76f4b01785`, analyzer SHA-256 `d2effbafba843fc1bb77ef9057d6192ebf436ffd22f25064fb7be355592adb44`.
- The figures were recomputed from the raw step logs and the server's own timings by a second script.

## The three-server 27B split took 1.5 s per token on a newer Doppler and 2.0 s on 0.3.0, one run each, 2026-12-30

**With only the Doppler package changed, the mean time per token of the dense 27B split fell from 2,004 to 1,484 ms, and the answer was
the same text.** Each version ran one session, one after the other. The runs were not alternated, so this is a finding and not a measured speedup. The entry above tests the newer version against one computer.

Linux ran layers 0 to 13, Windows Intel 14 to 44 and Windows AMD 45 to 63, over Wi-Fi in a private room. Pack 37 used the published
Doppler 0.3.0 and Pack 38 used commit `465771022`, which is 71 commits newer. Both used the same Reploid commit, plan, prompts, GPU limits and
[experimental options](../../native-participant.json#noticing-lost-packets-sooner-experimental). Each session had one warm-up and one answer of 256
tokens. The table covers the 127 tokens after the first.

| Mean per token | Doppler 0.3.0 | Doppler `465771022` |
| --- | ---: | ---: |
| Whole step | 2,004 ms | 1,484 ms |
| Linux GPU, 14 layers | 726 ms | 453 ms |
| Intel GPU, 31 layers | 676 ms | 426 ms |
| AMD GPU, 19 layers and choosing the token | 337 ms | 256 ms |
| Everything else: network, checks and copies | 266 ms | 349 ms |

- **Reading the prompt did not get quicker:** 21.1 s on 0.3.0 and 22.5 s on the newer commit.
- **A likely cause for the slow layers:** the Q4 matrix program in 0.3.0 keeps up to 3,584 inputs in fast GPU memory. The layers of this
  model need 5,120 and 17,408. Doppler `566b8bd70` rewrote that program. The two sessions differ by 71 commits, so this one was not tested alone.
- **What is still slow:** the Intel layers took more than 500 ms in 32 of 255 steps. In all 32 the Intel server had frozen for 120 ms or more.
- **Memory:** all three servers stayed inside their GPU limits, with nothing refused. At least 7.09 GiB stayed available on the Linux computer.

The newer Doppler waits for the GPU in a different place, so the "GPU wait" figures in the two sets of logs cannot be compared.

**Reproduction pins and private evidence digests (Packs 37 and 38)**

- Reploid `d7d7f23c45f72eb1e551648210d1b017f7205d6a`. Ordered plan SHA-256 `99d9d8251d33d40407193da668a2aff7e7396ec9e883407fe0dcf7b1ea51c2b9`.
- Doppler 0.3.0 is `883f97d9c241154324f71a51452a3952d8852ff4`, and the newer one is `465771022223dd159ac639737db35fa710940767`.
- Pack 37: manifest SHA-256 `f7e2ccc5511a99b98b91e45cb05d35ee3d1ad938614a66781becb7e57873bcc2`, rule SHA-256 `73e366f080f33495d2f0342814a08d022e2a5fc07f59b6ae29e80bbd857733a4`, runner SHA-256 `796de3d703334e8023935da1f39250dd7cccf0c14201f0f4c6d7a3b18e21f24c`.
- Pack 38: manifest SHA-256 `7bf72476bc093203f5b4c7785ccebea6385e56f8103d86ea72ddd35387967fcd`, rule SHA-256 `9d1b56f20789811dd428f6487d65274cba0d6232aa4801420f48d75e640f50fb`, runner SHA-256 `9815f849ed700b8d5bb3a0c7073862aa1e399603293f2a89aedc422dd7702845`.
- Both used analyzer SHA-256 `dd8f544022cbccc686d3e408e5d84ca89dcd6b954704f4b8b567cb879d9df075`. The figures were recomputed from the raw step logs by a second script.

## The 27B alone on the Linux computer stopped at the memory floor before its measured answers, 2026-12-30

**No solo time for the full answers came out of this test.** Pack 36b tried four GPU settings of `llama-server` on short warm-up answers and
picked the fastest, 44 layers on the GPU. The measured part then stopped, because available memory fell to 2.96 GiB and the floor was 3.00.

The Linux computer has 31 GiB of memory, and three standing model servers were running on it. About 14 GiB was available at the start, and its 2 GiB of
swap was already full. The model file is 16.6 GB, so parts of it had to be read from disk again for every token.

| Layers on the GPU | Time per token | First token | Read from disk per token | Memory left |
| ---: | ---: | ---: | ---: | ---: |
| 44 | 3,616 ms | 37.3 s | 5.1 GB | 3.19 GiB |
| 40 | 3,847 ms | 36.0 s | 6.2 GB | 4.17 GiB |
| 32 | 4,814 ms | 36.1 s | 8.1 GB | 5.81 GiB |
| 16 | 4,819 ms | 26.9 s | 7.4 GB | 9.12 GiB |

These are second answers of 21 tokens to one short question. They show which setting is quicker here, not how fast a long answer is.

- **The rule had a gap:** it chose the fastest setting without asking for room above the memory floor. Later solo runs use 40 layers.
- **The computer can be faster alone.** On 2026-12-29, with the same model servers loaded and 17.7 GiB available, two short answers took 0.9 to
  1.0 s per token with 32 layers on the GPU. The next two, from the same server with the same setting, took 3.6 and 5.3 s. So that much memory was not reliably enough.
- **An earlier try, Pack 36, was lost to a bug in the solo script,** which stopped on a keep-alive line from the server.

**Reproduction pins and private evidence digests (Pack 36b)**

- llama.cpp b13358, `llama-server` SHA-256 `742960b859e995b141a47d3f6e41112aaad3077f3ed9f7708a99741e16e56f0f`. UD-Q4_K_M GGUF of 16,564,259,744 bytes, SHA-256 `1bce504dfecd84153666928a41d8a66706f0158d3a317bc5196b72819d7dc529`.
- Manifest SHA-256 `253c75e9b1d7fb9ba857206b8cd34047c17c62d1aa7d98ae731232be5cd13c74`, rule SHA-256 `53ad046d8025e894b161979fded509112d9ce0b0a5a6b2c0125da618b0f04777`, runner SHA-256 `20d682eafebcd1d38d483136bbd110d07bbe8492aa1938b7222bafc4b2904fa1`, analyzer SHA-256 `fff113566c83258b4d82a6570f9642df8834899ecd933d94e82f46c948a2ba55`.

## A signal every 16 ms on the Intel GPU made the three-server split about 25% quicker per token, 2026-12-30

**With `--gpu-keep-awake --gpu-keep-awake-ms 16` on the Windows Intel server, the mean time per token of the Qwen 3.6 35B
split fell from 652 to 488 ms.** It was quicker in all four pairs of runs, by 22 to 27%. Steps with an Intel freeze fell from
559 to 60 of 1,016. **The split is still slower than one CPU:** in the
[solo test](#one-cpu-answered-the-same-prompts-about-twice-as-fast-as-the-three-server-split-2026-12-30) with these prompts,
the CPU took 258 ms per token.

Pack 35 ran the full split over Wi-Fi: Linux with layers 0 to 13, Windows Intel with 14 to 28 and Windows AMD with 29 to 39.
A browser asked the questions. In both settings all three servers sent
[follow-ups](../../native-participant.json#noticing-lost-packets-sooner-experimental) and the AMD server kept its GPU awake every 50 ms.
Only the Intel signal changed. Every run used fresh servers, one warm-up and two answers of 128 tokens.

| Pair | Ran first | Without | With | Change | Intel freezes, without / with |
| --- | --- | ---: | ---: | ---: | ---: |
| 1 | without | 651 ms | 480 ms | -26.2% | 142 / 18 |
| 2 | with | 728 ms | 532 ms | -26.9% | 149 / 11 |
| 3 | without | 622 ms | 483 ms | -22.3% | 136 / 18 |
| 4 | with | 607 ms | 456 ms | -24.8% | 132 / 13 |

A freeze is the main thread stopping for 120 ms or more, in a step or in the wait before it. The browser saw the same gain:
657 against 491 ms per token, median pair -25.6%. All 8 runs gave the same text, which is also the text of the earlier split runs.

**The rule fixed beforehand** called it faster if all four pairs were quicker and the median pair by at least 5%. It called the
freezes prevented if at most a quarter were left, with fewer in all four pairs. Both held, and no pair had to be repeated.

**Where the time goes now**

| Mean per token | Without | With |
| --- | ---: | ---: |
| Linux GPU running its layers | 98 ms | 100 ms |
| Intel GPU running its layers | 250 ms | 113 ms |
| AMD GPU running its layers | 55 ms | 55 ms |
| Everything else: network, checks and copies | 248 ms | 221 ms |

The three GPUs together now take 267 ms. Even with a perfect network the split would only about match that one CPU on this model.

The figures below had no rule set beforehand:

- **Energy per token on the Intel server was lower in all four pairs,** by 7 to 29%. This is the processor package's own
  counter, not power at the wall. In both settings it fell by about 40% after the second pair, for a reason that is not known.
- **CPU time per run fell** on the Intel server from 203 to 189 s.
- **The first step of an answer** took 7.7 s without and 7.1 s with the signal.
- **Late payloads were more common than in Pack 31:** 250 took 100 ms or more to arrive in 2,032 steps, against 52 in
  1,524 there with the same follow-ups. They came in both settings, 137 without and 113 with.

**Limits**

- One network, one set of three computers, one Intel GPU and driver, one model and two prompts.
- It is an experiment that is off by default. Other Intel GPUs were not tested.
- The cause of the freezes is still unknown. The signal avoids most of them and does not explain them.

**Reproduction pins and private evidence digests (Pack 35)**

- Reploid `d7d7f23c45f72eb1e551648210d1b017f7205d6a`, Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, `webgpu` 0.6.2 with Dawn (Vulkan on Linux, D3D12 on Windows). Ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`.
- 109-file manifest SHA-256 `61d2ee8719d6e4f0f1711b079c1ffd07df92320028d35faf776e9abaded66f70`, rule SHA-256 `829d592e1c730ccc5e4d5078745b37656ab41ee2c210c2c2e28d23db040f1e72`, runner SHA-256 `4dd5ce072a5d03e734f086d4c04eafbaa11b8b60aaff409c6b725483987583d8`, analyzer SHA-256 `ffd0d6064356dfdd49157a991e3a89e5a42fa9e1132c56caf5fdda4b59256308`.
- The figures above were recomputed from the raw step logs by a second script.

## An empty signal every 16 ms prevented most Intel slow steps, and compute every 50 ms did not, 2026-12-30

**On the Windows Intel stage alone, an empty signal about every 20 ms during a 220 ms wait cut the mean step from 358
to 99 ms and steps with a freeze from 118 to 11 of 240.** Real compute jobs sent less often did not prevent the
freezes. In this test it mattered how often work was sent, and not how much. The entry above tests the signal in the full split.

The entry below found that compute jobs of 4 to 5 ms prevent the freezes. Pack 34 looked for the least work that still
does. The setup was the same: layers 14 to 28 of the Qwen 3.6 35B split, synthetic inputs, one computer. Two fresh
processes each went through six settings in six rounds, in a balanced order. That gives 12 rounds and 240 steps for each
setting.

| Sent during the wait | Timer | Mean step | 95th percentile | Steps with a freeze, of 240 | Package energy per step |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nothing | | 358 ms | 1,540 ms | 118 | 1.87 J |
| **Empty signal** | 16 ms | **99 ms** | 109 ms | **11** | 1.07 J |
| Tiny job, one shader invocation | 16 ms | 88 ms | 103 ms | 6 | 1.05 J |
| Compute job of 4 to 5 ms | 100 ms | 210 ms | 573 ms | 53 | 1.44 J |
| The same job | 50 ms | 282 ms | 579 ms | 91 | 1.60 J |
| The same job | 16 ms | 103 ms | 97 ms | 14 | 1.14 J |

Windows timers run late: 16 ms was about 20 ms in practice, and 50 ms about 56 ms. The first signal or job went out as the wait
began, and none was sent while the GPU had not finished the one before. A freeze is the main thread stopping for
120 ms or more, in the step or in the wait before it.

**The rule fixed beforehand.** A setting prevents the freezes if it has at most a quarter as many as sending nothing and
fewer in at least 10 of 12 rounds. The pick is the first that does, in the order empty signal, tiny job, then the compute
job every 100, 50 and 16 ms, if its mean step is at most 25% longer than that of the job every 16 ms. All three 16 ms
settings had fewer in 12 of 12 rounds, so the pick is the empty signal.

**Output did not change.** All 1,440 steps gave the expected bytes. The GPU's own counts of tiny jobs and compute jobs
matched the numbers sent.

The checks below had no rule set beforehand:

- **Energy per step was lower than with nothing sent in 12 of 12 rounds** for each 16 ms setting, mostly because the steps
  ended sooner. Average power was similar, 2.6 to 2.9 W. This is the processor package's own counter, not power at the wall.
- **CPU time per step fell** from 309 to 127 ms with the empty signal.
- **The job every 100 ms moved freezes instead of preventing them:** 13 fell in steps and 40 in the wait.

**Limits**

- The empty signal in the entry below, which gave no clear change, differed in three ways: it was sent every 50 ms, first
  went out 50 ms into the wait, and did not wait for the GPU to finish the one before. This run does not separate those.
- The empty signal and the tiny job are too close to rank.
- The cause of the freezes is still unknown.
- One computer, one GPU driver and one part of one model were tested.

Reploid's experimental [`--gpu-keep-awake`](../../native-participant.json#keeping-the-gpu-awake-between-steps-experimental)
sends the same empty signal every 50 ms. The new `--gpu-keep-awake-ms` option sets that time. It was not part of this test,
which used a separate script.

**Reproduction pins and private evidence digests (Pack 34)**

- Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, `webgpu` 0.6.2 with Dawn on D3D12, Node 26.15.1. The configuration SHA-256 is `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0`.
- 15-file manifest SHA-256 `ffe6028ead85c555e21b5059a511c306fd2e105a29bf3adc518c38ab466a05fb`, rule SHA-256 `0645cd523e19789b59844f7498dfa82c8c90c02aab7f156f03bbca8274116ed5`, runner SHA-256 `add0166b3623378bad64f7fb80372c5e438168aebc98b05bd9ff49d524cdbc90`, analyzer SHA-256 `8f1e3cfdd1bda4a3cc937d3d69a89a9e3691fd9971095ed54c11d328d12e90ef`.
- The figures above were recomputed from the raw step records by a second script.

## Giving the Intel GPU work while it waited prevented most of its slow steps, 2026-12-30

**With small private compute jobs sent during a 220 ms wait, the Windows Intel stage's mean
step fell from 351 to 95 ms.** It was quicker in all 24 rounds. The empty signal that
`--gpu-keep-awake` sends gave no clear change. This is a test of one stage alone. It does not show that
the split gets faster, and power use was not measured.

In the split, about half of the Intel stage's steps are slow: the server's main thread freezes for
120 ms or more and the GPU answers late. In Pack 31 this happened slightly less than once a
second. It appears when the GPU has idle time between steps and hardly ever when it decodes
without a break, with Dawn and with Doe.

Pack 33 ran only the Intel stage of the Qwen 3.6 35B split, layers 14 to 28, with synthetic
inputs. Each of four fresh processes went through six settings in six rounds, in a balanced
order. That gives 24 blocks of 20 decode steps for each setting.

| Setting | Wait before each step | Mean step | Median | 95th percentile | Steps with a freeze, of 480 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nothing sent | 220 ms | 351 ms | 96 ms | 1,548 ms | 235 |
| Empty signal every 50 ms | 220 ms | 308 ms | 78 ms | 634 ms | 187 |
| Light work | 220 ms | 95 ms | 69 ms | 104 ms | 23 |
| Constant work | 220 ms | 77 ms | 54 ms | 96 ms | 35 |
| Nothing sent | 350 ms | 203 ms | 189 ms | 334 ms | 240 |
| Nothing sent | 450 ms | 121 ms | 86 ms | 365 ms | 42 |

Light work is a compute job of about 4 to 5 ms, sent about every 21 ms. Constant work is the
same job, sent again as soon as the last one ends. A freeze counts if it falls in the step or in the
wait before it.

**The rule fixed beforehand.** A setting helps if it is quicker than sending nothing in at least 18
of 24 rounds and its mean step is at least 15% shorter.

| Setting | Quicker rounds | Mean step | Result |
| --- | ---: | ---: | --- |
| Empty signal | 18 of 24 | -12.4% | No clear change |
| Light work | 24 of 24 | -73.1% | Helps |
| Constant work | 24 of 24 | -78.1% | Helps |

**Output did not change.** All 2,880 steps gave the expected bytes, and the GPU's own count
of jobs matched the number sent in every process.

The checks below had no rule set beforehand:

- **The freezes were mostly prevented, not moved into the wait.** The counts above include both.
  With constant work, though, long garbage collections did move: 7 fell in steps and 26 in
  the wait, against 28 and 7 with nothing sent.
- **Light work has a small cost.** Steps without a freeze took 77 ms with it and 61 ms without,
  probably because a step sometimes waits for a job to finish.
- **A larger young-generation heap made no visible difference.** Two processes used Node's
  `--max-semi-space-size=64` and had 76 collections of 100 ms or more, against 79 in the
  two that did not.

**Limits**

- The cause of the freezes is still unknown. Light work and the empty signal differ in two ways,
  real compute and a shorter interval, so this run does not show which of them matters.
- The few freezes after 450 ms are unexplained. They do not show that a longer wait avoids
  them: in Pack 31 every Intel step that followed a wait of 450 ms or more had one.
- One computer, one GPU driver and one part of one model were tested.
- Reploid has no option that sends such work.

**Reproduction pins and private evidence digests (Pack 33)**

- Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, `webgpu` 0.6.2 with Dawn on D3D12, Node 26.15.1. The configuration SHA-256 is `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0`.
- 20-file manifest SHA-256 `3e253b641b8bfd6f647eda3e9522010e87382d6a492ee9da167484af99b4444a`, rule SHA-256 `5d7c409b21ce4b736fb26568b9ebf3e02fef575cce898d6cc9dcd9f74a44358c`, runner SHA-256 `c43dbaa966153e1f641386d3e4b0a3638623da3e7d25d540d20570e5f9175480`, analyzer SHA-256 `5871fb29c10407ecc027eb852a9c72411c791e8e21045a976c027bae39e30059`.
- The figures above were recomputed from the raw step records by a second script.

## One CPU answered the same prompts about twice as fast as the three-server split, 2026-12-30

**On the same two prompts and the same 128-token limit, one computer's CPU decoded at
3.9 tok/s and the split at 1.64 tok/s.** A whole answer took 39.7 s against 84.0 s. The
slowest CPU turn beat the fastest split turn on both. The split still misses the
[goal of beating the best single-host CPU offload baseline](../../../README.md#project-goals).

Earlier entries compared the split with Pack 16, which had other prompts and shorter
answers. Pack 32 replaces that rough comparison. It ran the split's Linux computer alone,
with a Q4_0 GGUF of the same model in `llama-server` b13358, on the CPU only, with greedy
decoding and no prompt cache. Pack 16 had shown that the model does not fit on either Windows
computer and that this one could not offload it to its GPU. The server stayed loaded
between turns, as the split's servers do.

| Mean (range) | One CPU, 6 turns | Split, 12 turns of Pack 31 with the option on |
| --- | ---: | ---: |
| Decode time per token | 258 ms (170-425) | 610 ms (592-627) |
| Decode speed, from the mean time | 3.9 tok/s | 1.64 tok/s |
| Whole answer | 39.7 s (26.8-60.1) | 84.0 s (80.8-86.9) |
| Time to first token | 7.0 s (4.2-11.5) | 6.6 s (5.5-8.0) |

**The rule fixed beforehand.** One side counts as faster only if every one of its turns
beats every turn of the other. The CPU did, for decoding and for the whole answer. The
times to first token overlap, so they show no difference.

A check on a third prompt chose three threads: 5.3 tok/s, against 4.1 with four and 4.4
with two. The two measured prompts played no part in that choice.

- **The last two CPU turns were slower**, at 425 and 383 ms per token against 170-196 ms
  for the first four. The slowdown began in the middle of a turn, and the server then got less
  processor time. Another program was probably competing for the two cores, but the
  run did not record other processes. No turn was dropped or repeated.
- **The answers differ in wording.** The CPU's two answers part from the split's after 26
  and 3 characters. The two use different engines. Each gave the same text every time it repeated a prompt.

**Limits**

- One computer with two cores and 31 GiB of memory was tested. The model file is 20.8 GB and about
  13 GiB was free, so parts of it were read from disk again during the turns, 1.1 to 6.0 GB each.
- That computer was also sharing three other models' weights, as in the split's runs.
- The split's times start when the browser approves the request. The CPU's start when a
  client on the same computer sends it.
- This says nothing about a model that fits on no single computer.

**Reproduction pins and private evidence digests (Pack 32)**

- `llama-server` SHA-256 `742960b859e995b141a47d3f6e41112aaad3077f3ed9f7708a99741e16e56f0f`, GGUF SHA-256 `52312daa5b2190c1f5723d33c3315c01c55af4206f6c6e6eb63f3d8dd52bb85e`, options `--device none -ngl 0 --no-repack --fit off --cache-ram 0`, Node 22.23.2.
- 12-file manifest SHA-256 `323e6b290fca4f90ed4524f0b96970448052da7ca8fc7c6e4abfcd07453a692e`, rule SHA-256 `890955c8332798d4c503c646e974d0c7c33aa646898ea4f7a4024c38b4ea8611`, runner SHA-256 `85bffca4c678c2d75069d30cf6ce1981b0714bd3b1b77859cea13fb31506cc71`, analyzer SHA-256 `de36ea774235eb82737f0fee01b73e54c0ac83b47e13e81d88a287f1872d3028`.
- The decode times were recomputed from the time of each token.

## Follow-up messages made the three-server split about 6% quicker per token, 2026-12-30

**With `--send-follow-ups` on all three servers, mean decode time per token fell from
650 to 608 ms (1.54 to 1.65 tok/s).** It was quicker in all six pairs of runs. Long waits
for a payload fell from 188 to 52 of 3,048. The split is still slower than one CPU: Pack 16's
solo CPU process decoded a shorter answer at 4.3 tok/s, 2.6 times as fast.

Pack 31 is the first full split run with this option. The entry below had tested the
messages on the network alone. The model, three Node servers, layer cuts (14, 29), prompts and browser
requester were those of Pack 29, with a newer Reploid.

There were twelve sessions, each with freshly started servers: six with the option off and six
with it on, in the order off, on, on, off, off, on, on, off, off, on, on, off.
Neighbors form a pair. Each session ran one uncounted warm-up turn, then two turns of 128
tokens, which gives 254 decode steps. `--gpu-keep-awake` was on for the AMD server and all
servers wrote the step timing log in every session. A stall is a payload that took 100 ms or
more to arrive at a Windows server.

| Pair | Option off | Option on | Change | Stalls off | Stalls on |
| --- | ---: | ---: | ---: | ---: | ---: |
| 1 | 629 ms | 594 ms | -5.6% | 34 | 10 |
| 2 | 638 ms | 604 ms | -5.4% | 25 | 12 |
| 3 | 642 ms | 613 ms | -4.5% | 26 | 11 |
| 4 | 683 ms | 609 ms | -10.9% | 45 | 12 |
| 5 | 659 ms | 620 ms | -5.9% | 32 | 3 |
| 6 | 649 ms | 606 ms | -6.6% | 26 | 4 |

**The rules fixed beforehand.** The option counts as faster if it is quicker in at least
five of the six pairs and the median pair is at least 3% quicker. The median pair was
5.7% quicker, so the result is faster. Times measured in the browser agree, with a median of
5.8%. Separately, stalls count as reduced if they are at most half as many and fewer in at
least five pairs. Both held. Before the run, a simulation put the chance of finding a gain of about 6 to 8% at 77-100%,
assuming times vary as they did in Pack 29.

**Where the time went.** Each figure is the mean of the six sessions. The Windows figures include the network.

| | Option off | Option on |
| --- | ---: | ---: |
| Linux stage | 102 ms | 100 ms |
| Windows Intel stage | 404 ms | 387 ms |
| Windows AMD stage | 131 ms | 107 ms |
| Time lost to stalls, per step | 52 ms | 13 ms |
| Median step | 656 ms | 583 ms |
| 95th-percentile step | 1,452 ms | 1,227 ms |

The checks below had no rule set beforehand:

- **The gain comes from the stalls.** Steps without one took 588 ms off and 592 ms on.
- **The slowest steps improved.** The 95th-percentile step was quicker in all six pairs,
  by 3.6 to 22.9%.
- **The first step of an answer did not improve.** It averaged 6.1 s off and 6.2 s on.
- **CPU time hardly changed**, by less than 1% on each server.

**Output did not change.** All twelve sessions gave the same text and token counts,
and the same text as Pack 29. No pair had to be repeated.

The option stays off by default.

**Limits**

- One Wi-Fi network was tested. It loses many packets from the Linux computer to the Windows
  computers, as the entry below shows. On a network that loses few, the option has little to do.
- One set of three computers, one set of layer cuts and two prompts were tested.
- Power use was not measured.
- The solo CPU figure comes from another run with a different prompt, so it is a
  rough comparison.
- The Linux server was also sharing three other models' weights throughout.

**Reproduction pins and private evidence digests (Pack 31)**

- Reploid `2d88e573d0c3cb5cd1d6a65132e566e312f6ef6b`, Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, `webgpu` 0.6.2, Node 22.23.2 on Linux and 26.15.1 on Windows. The configuration SHA-256 is `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0` with ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`.
- 156-file manifest SHA-256 `5abbb94de45ca6f4505d96f1129f163b577a06e326007f38784d094f576209aa`, rule SHA-256 `8c5cd6b51ca13690f64cd86ceb6183274c6e617703b80d78df3418e7d02e3c13`, runner SHA-256 `889cce514c349a49006e5663692d25c7b30eaebb7edea85bcd1ef53cdb74787e`, analyzer SHA-256 `a717268f856fc1f2543c0858ea4f5aad7a1ba365a46e7d7091222c02d5aa1844`.
- The figures above were recomputed from the raw step logs.

## Three tiny messages after each send removed most lost-packet waits between the servers, 2026-12-30

**Over the real network, long waits for an 8 KB payload fell from 80 to 11 of 840
when three 1-byte messages followed each send.** There were fewer in all 12 pairs of
blocks. This was a network test with no model and no GPU work, so it does not show a
faster split. The method is now the option
[`--send-follow-ups`](../../native-participant.json#noticing-lost-packets-sooner-experimental),
off by default. It has not been run in a full split.

**Why it was tested.** In the Pack 29 split below, 267 of 4,064 payloads
took 100 ms or more to arrive at the Windows servers, and about half of those took
400-450 ms. When one of the last packets of a send is lost, WebRTC's data channel
waits for a timer of about that length before it sends the packet again. Later
messages make the loss visible sooner.

**The test (Pack 30).** One Linux computer exchanged payloads with a Windows
Intel and a Windows AMD computer over Reploid's partition channel, at the split's pace.
Waits stood in for the model. There were 420 steps with the messages off and 420 with them on,
in 24 alternating blocks. A stall is a payload that took 100 ms or more to arrive.

| | Messages off | Messages on |
| --- | ---: | ---: |
| Stalls, Windows Intel | 31 of 420 | 5 of 420 |
| Stalls, Windows AMD | 49 of 420 | 6 of 420 |
| Mean step | 521 ms | 429 ms |
| Median step | 417 ms | 408 ms |
| 95th-percentile step | 939 ms | 454 ms |
| Bytes sent | 13.75 MB | 14.30 MB (+4.0%) |

**The rule fixed beforehand.** The messages count as working if stalls are at most half
as many and fewer in at least 8 of the 12 pairs. Both held, so the result is that they work.

**Packets were lost in one direction only.** The messages do not prevent loss. They
shorten the wait after it.

| Direction, Pack 30 | Packets lost |
| --- | ---: |
| Linux to Windows Intel | 727 of 14,496 (5.0%) |
| Linux to Windows AMD | 790 of 11,630 (6.8%) |
| Both Windows computers to Linux | 0 of 22,095 |

**Where the packets go missing.** All three computers were on Wi-Fi. Three short
read-only checks followed (Packs 30b, 30c and 30d):

- **It is not specific to WebRTC or to IPv6.** Plain numbered UDP messages from the
  Linux computer were lost at similar rates: 23 of 280 on IPv4 and 21 of 280 on IPv6 to
  Intel, 16 and 18 of 280 to AMD.
- **Neither end counted these losses.** The Linux computer's send-drop and
  failed-transmission counters did not rise. The Windows network-card,
  IPv6 and UDP error counters we read did not account for them.
- **One misleading sign was ruled out.** Windows IPv6 header errors rose during the
  WebRTC tests. They rose at least as much with a connection open and no payload, and not at
  all in the plain UDP test, so they are not the lost payload packets.

This points to the stretch after the Linux computer's Wi-Fi sends a packet and before Windows
counts it: the router, its Wi-Fi link to the Windows computers, or their
Wi-Fi receivers. Which of these is not known.

**Limits**

- One Linux sender, two Windows receivers and one Wi-Fi network were tested. Other networks may lose
  fewer packets, and then the messages have little to do.
- The counters are what each system reports. Nobody captured the radio traffic.
- Plain UDP was tested only from Linux to Windows.
- Pack 30 used a test script with the same message count and spacing as the option,
  written before the option existed.

**Reproduction pins and private evidence digests (Packs 30, 30b, 30c and 30d)**

- Reploid `83540f02bc80214b8d8c85b6d30be5873d701db7`, `@roamhq/wrtc` 0.10.0, Node 22.23.2 on Linux and 26.15.1 on Windows.
- Manifest SHA-256: Pack 30 `08fd1ba1bd5639dae8eff4e5237b00a3a81aa151e7ecba9fac305118320f8059`, 30b `b75e10875e84887901d3abc4d0a5a97bb2871f943ab8e2e6dc9c555d9f291d36`, 30c `bc8d4f9ea08739c3a8e7787acbd8ab2831752792f184cc842c161b82e164b749`, 30d `b245c90b936572ed14325541570be34fcbd35debcfc92e9dc49a9ee137d8549a`.
- The Pack 30 figures were recomputed from the raw rows. The figures for 30b, 30c and 30d were checked against their counter files or results file.

## Keeping the AMD GPU awake made the three-server split about 20% quicker per token, 2026-12-30

**With `--gpu-keep-awake` on the Windows AMD server only, mean decode time per
token fell from 799 to 649 ms (1.25 to 1.54 tok/s).** It was quicker in all four
pairs of runs. The split is still slower than one CPU: Pack 16's solo CPU
process decoded a shorter answer at 4.3 tok/s, 2.8 times as fast.

Pack 29 is the first full split run with this option. The entry below had tested the
idea on one stage alone. The three Node servers, layer cuts (14, 29) and browser
requester were those of Pack 20, with a newer Reploid and Doppler.

There were eight sessions, each with freshly started servers. Four had the option
off and four had it on, in the order off, on, on, off, off, on, on, off.
Neighbors form a pair. Each session ran one uncounted warm-up turn, then two turns of 128
tokens, which gives 254 decode steps. All servers wrote the step timing log in every session.

| Pair | Option off | Option on | Change |
| --- | ---: | ---: | ---: |
| 1 | 801 ms | 622 ms | -22.3% |
| 2 | 814 ms | 649 ms | -20.2% |
| 3 | 785 ms | 680 ms | -13.3% |
| 4 | 795 ms | 645 ms | -18.9% |

**The rule fixed beforehand.** The option counts as faster if it is quicker in all
four pairs and the median pair is at least 10% quicker. The median pair was
19.6% quicker, so the result is faster. Times measured in the browser agree, with a
median of 19.0%.

**Where the time went.** Each figure is the mean time per token for that server's
stage, seen from the server that starts the route. The Windows figures include the network.

| Server | Option off | Option on |
| --- | ---: | ---: |
| Linux | 101 ms | 100 ms |
| Windows Intel | 385 ms | 404 ms |
| Windows AMD | 299 ms | 131 ms |
| AMD submission wait alone | 200 ms | 43 ms |

The AMD submission wait was lower in all four pairs. The checks below had no rule set beforehand:

- **A typical step gained less than the mean.** The median step was 10-15% quicker,
  with a median pair of 11.0%.
- **The slowest steps did not improve.** The 95th-percentile step changed by -14.9,
  +7.8, +3.9 and +2.2% in the four pairs.
- **The first step of an answer did not improve.** It averaged 6.4 s off and 6.6 s on.
- **The Intel stage was slower in three of the four pairs**, by 6.7% in the median
  pair. The cause is not known. Intel is now the largest part of each step.
- **The AMD server used less CPU time**, 106 s a session against 162 s, start-up included.

**Output did not change.** All eight sessions gave the same text and token counts.
No pair had to be repeated. A first launch stopped during setup, before
any server started, and is not counted.

The option stays off by default.

**Limits**

- One AMD GPU, one set of layer cuts and two prompts were tested.
- Power use was not measured.
- The solo CPU figure comes from another run with a different prompt, so it is a
  rough comparison.
- The Linux server was also sharing three other models' weights throughout.
- Pack 20 used an older Doppler, so its times are background and not a baseline.

**Reproduction pins and private evidence digests (Pack 29)**

- Reploid `6e07339dd630fe8b8ff7dfbfeb570afd0ac62120`, Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, `webgpu` 0.6.2, Node 22.23.2 on Linux and 26.15.1 on Windows. The configuration SHA-256 is `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0` with ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`.
- Report SHA-256 `c8ba910e37121426bfb8b9d2c1fd66148e02c78f666037f870899c49b2be9514`, 111-file manifest SHA-256 `a75545edebca4b062025c0b8c112a04812067ef96cc1044c0735aca691c3adaf`, runner SHA-256 `108fedfc4c2fd1b9fb87bbaed06ccba0e8a0d76902fb2acadb22426a575d3ea8`.
- The figures above were recomputed from the raw step logs.

## Keep-alive nearly ended the slow steps after a pause on AMD, not on Intel, 2026-12-30

**Sending an AMD GPU a tiny piece of work about every 60 ms during a pause cut
slow decode steps from 104 of 120 to 1 of 120.** On an Intel GPU many steps
stayed slow, and its two runs gave no verdict under the rule fixed beforehand.
This was one stage alone, so it does not show a faster split.

The entry on idle gaps below found the slow steps and tried the same simple
keep-alive, with the setups always in one fixed order. Packs 28a-28c tested it
again with the order varied, and added a version that also runs a shader.

Every decode step came after a 450 ms pause. That is close to the wait each
Windows server has between its steps in the split, judging by Pack 20's times. During the pause the process did one of:

- **Nothing.**
- **Simple keep-alive:** a 4-byte write and an empty submission.
- **Keep-alive with a shader:** the same write, and a shader that adds one to a
  private counter. The counter matched the number of submissions in all six
  processes, so the shader did run.

Each run had 12 blocks, six in each of two fresh processes. A block ran the three
setups one after another, ten steps each, and the six blocks of a process covered
all six orders. That is 120 steps per setup. A step is slow if it took over 100 ms.

| | Nothing | Simple keep-alive | Keep-alive with a shader |
| --- | ---: | ---: | ---: |
| **AMD RDNA 3 (Pack 28b)**: slow steps | 104 of 120 | 1 of 120 | 1 of 120 |
| Median and mean step | 374, 438 ms | 54, 60 ms | 55, 59 ms |
| CPU time, pauses included | 65.5 s | 11.5 s | 12.0 s |
| **Intel Xe2 (Pack 28a)**: slow steps | 35 of 120 | 33 of 120 | 31 of 120 |
| Median and mean step | 88, 152 ms | 91, 138 ms | 89, 138 ms |
| CPU time, pauses included | 18.5 s | 17.4 s | 19.4 s |
| **Intel Xe2 (Pack 28c, repeat)**: slow steps | 31 of 120 | 23 of 120 | 27 of 120 |
| Median and mean step | 85, 167 ms | 89, 123 ms | 89, 149 ms |
| CPU time, pauses included | 18.9 s | 15.8 s | 19.7 s |

**The rule fixed beforehand.** A run counts only if at least 36 of the 120 steps
with nothing sent were slow. A keep-alive then works if at most 12 of its steps
were slow and it had fewer than "nothing" in at least 10 of the 12 blocks.

- **AMD:** both versions work, with fewer slow steps in 12 of 12 blocks. The
  shader added nothing over the simple version.
- **Intel:** no verdict. "Nothing" gave 35 and 31 slow steps, both under 36, and
  only one repeat was allowed. Neither version came near 12 slow steps in either
  run, which agrees with the earlier result that keep-alive did not fix Intel.
- **A hint on Intel, not a finding:** steps over 200 ms fell from 20 to 14 and 11
  in Pack 28a, and from 22 to 13 and 14 in Pack 28c. The first run suggested that
  limit, and no rule was set for it.

**Output did not change.** At each position every setup gave byte-identical
output: activations on Intel, in both runs, and full logits on AMD.

Reploid's Node server now has the simple version as an experimental option,
[`--gpu-keep-awake`](../../native-participant.json#keeping-the-gpu-awake-between-steps-experimental).
It is off by default and did not run in these tests, which used a separate script.

**Limits**

- One computer of each GPU type was tested, on one stage each, at one pause
  length. No run used the whole split.
- Power use was not measured.
- The AMD stage returned full logits for the comparison. Reploid does not ask
  for them, so these are not its production step times.
- The timer was set to 50 ms, but Windows fired it about every 63-64 ms.
- A 1 ms timer that detects freezes ran in every setup, so even "nothing" was
  not a fully idle process.

**Reproduction pins and private evidence digests (Packs 28a-28c)**

- All used Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, Node 26.15.1, `webgpu` 0.6.2, D3D12, and the f32 configuration and ordered plan pinned in the entry on Doe and Dawn below. All ran the same script, SHA-256 `79b858d2258a3d5f9e21ea548d92b807de113eb0af4518a8867b845851a63e93`.
- Pack 28a (Intel): report SHA-256 `093fa4c33699314bbbec73591a74802abb47a6184d9c93a42cbd48b6e07e34ce`, 19-file manifest SHA-256 `5440a1174b8e63e778eb408b0f4caeb7504c8ffbcf8ff1e686d3737562bb8851`.
- Pack 28b (AMD): report SHA-256 `b2d4604b519ff62a7a40657b0bebe22aa65ff8aa6f2d8b68b740a974a2879078`, 19-file manifest SHA-256 `e8d98c28d8bf60288e942bbd7e972710e610e0ab23daf4216f9e9cdf51fd6424`.
- Pack 28c (Intel): report SHA-256 `bcbfdc34f59a9462ee8706a04c9ee94a4307480c8c855ecb3c78fcb6d119abd3`, 19-file manifest SHA-256 `f341edf3bd2f98f86873035eb7a45210149dcc620bf02c30a5f72283b5bb4340`.
- The figures above were recomputed from the raw rows. Where a report's wording differs, this entry applies.

## A fix made Doe's decode output repeatable and equal to Dawn's, 2026-12-30

**With a fix to how Doe numbers subgroups, every decode step was byte-identical
between runs and matched Dawn exactly, on an AMD and an Intel GPU.** No speed
cost was found. The entry below reported that Doe's decode output changed from
run to run on Intel. These runs confirm the cause suspected there.

Doe numbered the subgroups of a shader in the order they arrived, which can
change between runs. At least one Doppler decode shader adds partial sums in that
order, so the rounding changed too. The fix numbers each subgroup by its lowest
invocation instead. It had not been merged into Fawn when this was written.

Each row compares five runs of old Doe with five of fixed Doe, in alternating
order. The setup was the same single-stage test as in the entry below, with f32
activations.

| Decode output | Compared | Old Doe, steps identical in all runs | Fixed Doe, steps identical in all runs | Fixed Doe against Dawn |
| --- | --- | ---: | ---: | --- |
| Intel Xe2, Pack 27b | Activations | 0 of 25 | 25 of 25 | Identical |
| Intel Xe2, Pack 27c | Activations | 0 of 25 | 25 of 25 | Identical |
| Intel Xe2, Pack 27e | Activations | 0 of 25 | 25 of 25 | Identical |
| AMD RDNA 3, Pack 27c | Full logits | 0 of 10 | 10 of 10 | Identical |

- **The AMD variation had been hidden.** Pack 26 compared only the chosen tokens
  there, and those never changed. The logits of old Doe did, with a relative
  error against Dawn of 1.7e-7 and 2.7e-7 in the two steps compared in full.
- **Prompt processing** was already identical in every run, with both versions.

**Speed.** A rule fixed beforehand called a change slower if the median pair was
more than 2% slower and at least four of five pairs were slower.

| Intel Xe2, fixed against old Doe | Pack 27c | Pack 27e, repeat |
| --- | ---: | ---: |
| 64-token prompt | 4.6% slower, 4 of 5 pairs slower | 8.5% faster, 1 of 5 pairs slower |
| 16-token prompt | 4.3% faster, 2 of 5 pairs slower | 5.0% faster, 0 of 5 pairs slower |
| Decode step | 2.8% slower, 3 of 5 pairs slower | 4.2% faster, 0 of 5 pairs slower |

Pack 27c marked the 64-token prompt as slower, so Pack 27e repeated the test, and
only that case could decide it. The repeat cleared it. Over both packs 5 of 10
pairs were slower, with a median of 0.3% faster. Results that move this much
between packs do not show that the fix makes anything faster either. On AMD,
neither decode nor a 16-token prompt was measurably slower.

**Limits**

- One computer of each GPU type was tested, on one stage each, with the shaders
  this model uses. Other models, workgroup sizes and subgroup sizes were not.
- The comparison with Dawn used one Dawn run per GPU. In Pack 26, ten Dawn runs
  on the Intel GPU were identical to each other.
- Reploid still uses Dawn by default.

**Reproduction pins and private evidence digests (Packs 27b, 27c and 27e)**

- All used Doppler `90420bca0a8d09e4d49c156403e91fbef0046158`, Node 26.15.1, D3D12, and the f32 configuration and ordered plan pinned in the entry below. Dawn was `webgpu` 0.6.2.
- Old Doe was Fawn commit `3ef8474dbcd5326b8d0e4a3781f78e112d842cfa`. Fixed Doe changed only `runtime/js/wgsl-hlsl.js`, from SHA-256 `2c96e0c5de0380ef33bc5020ad6922d2b10a942cefd283652596ab29c447a02a` to `fdc8efd7b0d9b42bad3b7966e40a82bc53535bc298a526c76cc696eff8398eb0`.
- Pack 27b (Intel): report SHA-256 `0c3dd4eb46144fdca301bfe301ac98154f2ef700635ac6097ae1eebf71e5f51a`, 51-file manifest SHA-256 `7e4e12d720cf20419c555589151d6d96a69f30081cc0f954b9d11856ef905319`.
- Pack 27c (AMD): report SHA-256 `c60ce19d27d6f3cbfe43ba95f726c53c62170a317974e3533848c3244c2628f5`, 49-file manifest SHA-256 `8263248b239abe069013989889e7dbea07adfb25e96a49d302ff970f042d3e7a`.
- Pack 27c (Intel): report SHA-256 `09daabfd93f61ad777d3237f12d0d455b9def576f0b380063247bd0306eac86b`, 43-file manifest SHA-256 `2a55291b84a4b16683f05329efb965a10e300ff46f56d04966601dc5b68d9233`.
- Pack 27e (Intel): report SHA-256 `1045718973524487b893e2ee7c724219581536730f42d78af84e9fa63587af3e`, 43-file manifest SHA-256 `2832f8e487327e55dfee491f772715beb37e612feb3894f82f64269e2f00e2d4`.
- The figures above were recomputed from the raw rows. Where a report's wording differs, this entry applies.

## Doe used less CPU than Dawn, and merged GPU waits gave no speed gain, 2026-12-30

**Doe, an alternative WebGPU provider, used about half of Dawn's CPU time or less
per decode step on two Windows GPUs.** It did not remove the slow steps after a
pause, it started more slowly on Intel, and its decode output on Intel varied
slightly between runs. A Doppler change that merges GPU waits gave the same
output wherever that could be checked, and was not measurably faster.

Packs 25, 26 and 26b ran one stage of the Qwen 3.6 35B split alone in a Node
test script, as in the entry below: synthetic inputs, no WebRTC, no other
computer. Reploid still uses Dawn by default.

**Doe against Dawn (Pack 26, f32 activations).** Each column covers ten runs,
five with each Doppler version. Values are medians of the runs, with the range
in brackets, unless the row says otherwise.

| | AMD RDNA 3, Dawn | AMD RDNA 3, Doe | Intel Xe2, Dawn | Intel Xe2, Doe |
| --- | ---: | ---: | ---: | ---: |
| CPU time per decode step | 100 ms (96-123) | 41 ms (34-48) | 74 ms (57-92) | 34 ms (28-39) |
| Decode step, no gap | 36.4 ms (35.8-46.1) | 32.4 ms (32.3-32.5) | 55.9 ms (53.7-65.7) | 49.1 ms (43.8-51.0) |
| Long garbage collection, total in 250 decode steps | 936 ms | 0 ms | 373 ms | 23 ms |
| Start to first measured step | 44 s (40-48) | 38 s (37-42) | 106 s (102-126) | 114 s (110-146) |
| Steps over 100 ms after a 350 ms gap | 24 of 60 | 17 of 60 | 29 of 60 | 30 of 60 |
| Steps over 100 ms after a 700 ms gap | 39 of 60 | 45 of 60 | 60 of 60 | 60 of 60 |

- **CPU time** is for the whole process, so it can exceed the length of a step.
  Pack 25 compared the providers once per GPU, with an older Doppler, and found
  the same direction: 83 against 45 ms on AMD, 67 against 45 ms on Intel.
- **Step speed is not a fair race here.** On each GPU all the Dawn runs came
  before the Doe runs, so a drift in the machine could explain part of the gap.
- **Slow encoding.** Doe took over 100 ms to encode 7 of 370 decode steps on AMD
  and 15 of 370 on Intel. Dawn never did.

**Doe's decode output on Intel changed from run to run.** With identical inputs
and the same Doppler version, no two runs matched exactly on any decode step.
Prompt processing matched exactly, and so did every Dawn run. The one f32 pair
compared in full, one run of each Doppler version, had a relative error of
6.3e-7. The likely cause is that Doe numbers a shader's subgroups in arrival
order, and at least one Doppler decode shader adds its partial sums in that
order. A fix had not been tested on the model when this was written. On AMD only
the chosen tokens were compared, and those matched, so smaller differences there
would not have shown.

**Merging GPU waits did not make a step faster.** The Doppler change replaces a
wait for the GPU followed by a readback with one combined wait. Packs 26 and 26b
alternated the versions with and without it, five pairs at a time.

- **Output:** on Intel with Dawn, every checked activation was byte-identical,
  with f32 and f16 transfer. On AMD every token was identical with both
  providers. On Intel with Doe, prompt processing was byte-identical, but decode
  could not be judged that way because Doe already differed from itself.
- **Speed:** Pack 26 made 18 comparisons under a rule fixed beforehand. None was
  faster, 17 showed no clear difference and one was slower: 64-token prompts on
  Intel with Dawn and f16 transfer, by 2.6%.
- **Repeat:** Pack 26b repeated that case and measured 0.8% slower, within the 2%
  limit, so it was cleared. Over both packs the new version was slower in 8 of 10
  pairs, by a median of 1.9%. A slowdown of that size is neither shown nor ruled
  out.

**Waiting before asking for a result cut CPU time, at a cost on Intel.** A
diagnostic delayed each readback request by 15 ms, with Dawn. Over 20 steps
without gaps, CPU time fell from 2.73 to 1.47 s on AMD and from 1.63 to 0.89 s on
Intel. The median step stayed near 42 ms on AMD and rose from 55 to 67 ms on
Intel. Slow steps after gaps remained. This was one run per setting, and it is
not enabled in Reploid.

**Limits**

- One computer of each GPU type was tested, on one stage each. No run used the
  whole split, so none of this shows a faster answer.
- "Slow" here means the whole step took over 100 ms. The entry below counts the
  submission wait instead, so the two sets of counts are not directly comparable.
- Converting activations to f16 was tested on Intel only. Running the model
  itself in f16 was not tested.

**Reproduction pins and private evidence digests (Packs 25-26b)**

- Pack 25 used Doppler `8e9db2d22454a277728693f9dfb14dafe11bc906`. Packs 26 and 26b compared `90420bca0a8d09e4d49c156403e91fbef0046158` with `111e198c6652c3ade33293a6fa4e4ef2080c0f4e`.
- All used Node 26.15.1. Dawn was `webgpu` 0.6.2. Doe was the JavaScript D3D12 provider at Fawn commit `3ef8474dbcd5326b8d0e4a3781f78e112d842cfa`. All runs used D3D12.
- Configuration SHA-256: `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0` for f32 transfer and `9b283fef9878a5e1c30340657b0b4926e90c934adc49053b128750fe61ed263d` for f16. Pack 25's AMD runs did not record it.
- Ordered plan SHA-256: `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6` for f32 transfer and `adc9c28faa8c235d69ecf64746e2f99078e5227b49bcd540b9dc44d834924b0f` for f16.
- Pack 25: report SHA-256 `7ce41d7f06e5dbe35f18cceec89197deead623cd7b33f1c1b78b30e83a5d86d3`, 27-file manifest SHA-256 `4f23a47357d7f709ccab39304a44c1fcbcce87040c1c4dbeb0c40376910935ef`.
- Pack 26: report SHA-256 `1798bb2a9b1e486d498d03acb94ae5e9ca77db212901041eb47ac3586c290c3a`, 204-file manifest SHA-256 `e0e2f00c8fa71a316ba05e7d11a6d5f1dc0fcf477e850b13a90726ee20b6c8b5`.
- Pack 26b: report SHA-256 `56c1860478f5ead52c3c9c16d3f0da24d421d9804007e23ba7827df282e92080`, 42-file manifest SHA-256 `25ea27fe7d4133f3bc573b33de046e8ee5008a88d4a89cb85d047448b992da8c`.
- The figures above were recomputed from the raw rows. Where a report's wording differs, this entry applies.

## Idle gaps slowed decode steps on two Windows GPUs, 2026-12-30

**A pause before a decode step often made the step wait hundreds of
milliseconds for the GPU.** It happened on an AMD and an Intel integrated GPU,
with both D3D12 and Vulkan. Back-to-back decoding showed almost none of it.
The cause is not known.

Pack 20 below left slow submission waits on both Windows servers unexplained.
Packs 21-24 ran one stage of the same Qwen 3.6 35B split alone in a Node test
script, with synthetic inputs, no WebRTC and no other computer. The waits
still appeared, so neither the network nor WebRTC is needed to cause them.

**Steps that waited over 100 ms (Packs 22-24).** After a gap, the median slow
step waited 267-458 ms, depending on the run. The median for the other steps was
24-41 ms. Both ranges cover the plain and CPU-timer runs.

| GPU and setup | No gap | 100 ms gap | 350 ms gap | 700 ms gap | 1500 ms gap |
| --- | ---: | ---: | ---: | ---: | ---: |
| AMD RDNA 3, D3D12 | 18 of 1,071 | 2 of 50 | 31 of 60 | 30 of 49 | 1 of 20 |
| AMD RDNA 3, Vulkan | 10 of 595 | 0 of 50 | 15 of 30 | 19 of 24 | 1 of 20 |
| AMD, D3D12, CPU timer only | - | - | 8 of 15 | 12 of 15 | - |
| AMD, D3D12, keep-alive every 50 ms | 11 of 707 | 1 of 50 | 0 of 45 | 0 of 39 | 0 of 20 |
| Intel Xe2, D3D12 | 22 of 943 | 8 of 50 | 22 of 45 | 34 of 34 | 20 of 20 |
| Intel Xe2, Vulkan | 27 of 595 | 12 of 50 | 15 of 30 | 24 of 24 | 20 of 20 |
| Intel, D3D12, CPU timer only | 25 of 595 | 12 of 50 | 14 of 30 | 24 of 24 | 20 of 20 |
| Intel, D3D12, keep-alive every 50 ms | 7 of 595 | 10 of 50 | 13 of 30 | 10 of 24 | 11 of 20 |

With no gap, all but one of these slow steps also had a main-thread freeze of
100 ms or more, described below. The one exception was on AMD with Vulkan.

- **CPU timer only** woke the process every 50 ms during the gap without using
  the GPU. It did not help on either GPU.
- **Keep-alive** sent a 4-byte write and an empty submission during the gap.
  On AMD no step after a gap of 350 ms or more was slow, 0 of 104 over two
  runs. Sending it every 100 or 200 ms gave 0 and 1 slow steps of 30, too
  close to rank the three intervals.
- **Keep-alive did not fix Intel.** Many steps stayed slow, and the main
  thread was also blocked for 126-162 ms during some of the gaps.
- In Pack 24 all five setups chose the same 43 tokens. Logits were not compared.

Keep-alive was an experiment and is not enabled in Reploid.

**Long freezes are a second, separate problem.** On both GPUs the main thread
sometimes stopped for 100 ms or more around a long garbage collection, with or
without gaps. The longest freeze in a measured step was 0.74 s on AMD and
1.58 s on Intel; the longest single collection was 0.31 and 0.83 s. The likely
source is `webgpu` 0.6.2. While a GPU wait is pending, its Dawn binding polls
by calling `setImmediate` again and again, and each call leaves garbage. In
Pack 21's CPU profile, `processImmediate` alone took 5.1 s of a 66.6 s run
that included model loading.

Pack 22 also tried polling less often on AMD with D3D12, which is not in the
table. Slow steps with no gap went from 12 of 695 to 5 of 590, but after a
700 ms gap all 24 steps were slow, against 12 of 24. It is not a fix.

**Limits**

- JavaScript timing covers the whole wait. It cannot separate the delay before
  the GPU starts, the GPU's own work, and the delay before JavaScript hears
  that it finished.
- One computer of each GPU type was tested. Setups ran one after another in a
  fixed order. Packs 22 and 23 repeated the plain D3D12 setup at the end and it
  was still slow; Pack 24 did not repeat it.
- Pack 21 ran with garbage-collection tracing and a CPU profiler, so it is not
  in the table. It showed the same pattern on AMD with D3D12: 0 of 20 slow
  steps with no gap, 10 of 20 at 350 ms and 6 of 10 at 700 ms.
- These runs measure single steps of one stage. They say nothing about the
  speed of the whole split, which is still slower than one CPU.

**Reproduction pins and private evidence digests (Packs 21-24)**

- All four used Doppler `8e9db2d22454a277728693f9dfb14dafe11bc906`, `webgpu` 0.6.2 and ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`. Packs 22-24 used Node 26.15.1.
- The scripts load the unprofiled configuration by the same file name as Pack 20, whose SHA-256 is `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0`. The runs did not record the digest themselves.
- Pack 21 (AMD): report SHA-256 `66aeea8c8881c644028bab1ee16a4e4328e9f37aaf3e80b062045a20df0aa45b`, 9-file manifest SHA-256 `5dc2279da30147ba49a768bc91e57c261263415528a3f7389dbb2af111f75e44`.
- Pack 22 (AMD): report SHA-256 `d1b2c5e02fe00b5e824087db96f7f09135b18a969bf31827185817afbd191c2b`, 21-file manifest SHA-256 `ab1966cfa73252a5106554a7bb5ad1a836b9f7ff4422edd6344a284be5bafe28`.
- Pack 23 (Intel): report SHA-256 `3b5c9eb150c37a171ecf3ccebf855d0a838b24203bdb498415afbcc6d775c574`, 21-file manifest SHA-256 `16d322cc79f808d4190026583c25b98af5477948fdb6520a69aeb40c0629fe07`.
- Pack 24 (AMD): report SHA-256 `3399a86b0bb0f03215456955675f7dd002af89a48fb479316aba28025c11f200`, 21-file manifest SHA-256 `1abb12ee45096ff09219ea3a42a11fb8238851b35c5682ea99df480908f51b68`.
- The counts above were recomputed from the raw rows. Where a report's wording differs, this entry applies.

## Three servers answered five 128-token turns at 1.24 decode tok/s, 2026-12-29

**The split ran for 640 tokens without a failure, and it is still slower than
one CPU.** Pack 20 decoded five consecutive 128-token turns at 1.238 tok/s
overall. Pack 16's solo CPU process decoded a 21-token answer at 4.3 tok/s,
3.5 times as fast. The split has yet to [beat solo CPU offload](../../../README.md#project-goals).

This entry covers two runs on the same three Node servers and browser as
Pack 18 below. Pack 19 moved the layer cuts. Pack 20 returned to Pack 18's
cuts with a newer Doppler, and also traced GPU time on Pack 19's cuts.

| Warm prompt (p2), profiler off | Layer cuts | Doppler | Time to first token | Total time | Decode tok/s |
| --- | --- | --- | ---: | ---: | ---: |
| Pack 18 | 14, 29 | `08644cbeb` | 4.53 s | 18.56 s | 1.425 |
| Pack 19 | 22, 32 | `08644cbeb` | 5.13 s | 20.05 s | 1.341 |
| Pack 20 | 14, 29 | `8e9db2d22` | 6.40 s | 22.18 s | 1.268 |

Each row is one warm turn, so the table cannot separate a change from
ordinary variation. Pack 20 also raised the output limit from 64 to 128
tokens. Its difference from Pack 18 is therefore not a measurement of the
newer Doppler alone. All p1 and p2 answers matched the reference text verbatim.

**Moving layers off Windows did not remove the waits (Pack 19).** Peak GPU
buffers fell from 6.78 to 4.54 GiB on the Windows Intel server and from 5.32
to 3.98 GiB on the Windows AMD server. Their mean submission waits were 233.50
and 166.56 ms, against 222.00 and 180.91 ms in Pack 18. The Linux server took
on eight more layers and its mean decode step rose from 100.89 to 154.36 ms.

**Sustained decode (Pack 20, profiler off).** Every turn stopped at its
128-token limit. No stage rejected a GPU allocation.

| Turn | Time to first token | Total time | Decode tok/s | Mean logits readback (range) |
| --- | ---: | ---: | ---: | ---: |
| 1 | 6.87 s | 109.23 s | 1.241 | 22.57 ms (0.58-496.49) |
| 2 | 7.12 s | 116.68 s | 1.159 | 27.08 ms (0.58-482.60) |
| 3 | 5.91 s | 108.45 s | 1.239 | 28.68 ms (0.57-486.54) |
| 4 | 7.93 s | 111.96 s | 1.221 | 1.55 ms (0.60-77.62) |
| 5 | 7.58 s | 102.10 s | 1.344 | 1.19 ms (0.59-44.99) |

On p2 the readback averaged 0.68 ms, against 20.58 ms in Pack 18. The longer
turns show that this is not a settled improvement: occasional steps near
500 ms brought the mean back to 22-29 ms in three of the five.

**Where the time goes.** A separate Pack 20 phase used cuts 22, 32 with
Doppler's profiler on. Its wall times are not comparable with the runs above.
GPU timestamps on the warm turn averaged 120.63 ms per token on Linux, 32.93 ms
on Windows Intel and 32.08 ms on Windows AMD. The sum, 185.64 ms, would be
5.39 tok/s if nothing but kernels took time. It is a bound on kernel work for
that split, not a speed that was reached. GPU memory counters on both Windows
servers stayed within 15 MiB during that turn, so the trace shows no sign of paging.

With the profiler off, mean submission waits on the two Windows servers were
184-259 ms per token in every turn, with single steps up to 1,135 ms. **The
cause is still open.** What the evidence does and does not show:

- In the profiled phase, the Node main thread on both Windows servers was
  blocked for more than 200 ms at a time. The gather worker thread in the same
  process was not. Event-loop delay was not measured with the profiler off.
- The profiled phase also shows 160-183 ms per token of execution time outside
  the named counters on Windows. That gap is 1 ms or less in every unprofiled
  turn. The likely source is the profiler, which reads its timestamps back
  from the GPU after the submission wait has been recorded.
- With the profiler off, warm and sustained turns also spent 46-132 ms per
  token on the Windows stages outside execution, against 3-4 ms on Linux. These
  are not like for like: the Linux server starts the route, so only the
  Windows figures include a network request and its reply.
- The main thread held about 1.1 GiB of array buffers throughout. The size and
  timing match a 1 GiB segment that Doppler's loader reserves and does not use,
  plus one 64 MiB read buffer. The reservation was reproduced on Linux without
  a GPU. Nothing links it to the waits: it was present in calm periods too.

Reploid did not yet ask the final stage to skip its logits, so these runs did
not exercise Doppler's 4-byte token readback. Testing two physical phones over
cellular networks remains open.

**Reproduction pins and private evidence digests (Packs 19 and 20)**

- Both runs used Reploid `8522ce8ef4c18665a737f9983073155c650b395c` and model manifest SHA-256 `ff94371d6acb342ffdfd6c78b2d30379d30124ac3684a4fcbf05db6c328ddfe2`.
- Pack 19: Doppler `08644cbebef4656ff17fc36610e132f5d10966c0`, configuration SHA-256 `f376ad4dce43c1a2786fec79723e6f2b5203bda6f105ece31c19d5dc7a316b40`, ordered plan SHA-256 `452431cb7ab3811d302a7025484a7f7ca4993ebb54c3a0d2eb79ad864b191dde`.
- Pack 19: report SHA-256 `93e7d0f355dae83880de978f5d8f8ffded825a8046b5d2bf4468df48426be338`, partition summary SHA-256 `fadb2a482a3392da0c8da45e2cd30aa1fa17a002cc3578d020e3456eee630df4`, 19-file manifest SHA-256 `0e29c62628306742e2918576fde0fb37af872cab4fdc45b537743acddaf18f58`.
- Pack 20: Doppler `8e9db2d22454a277728693f9dfb14dafe11bc906`. The unprofiled configuration SHA-256 is `50dc553309ce187e251db2ec9ea4a2bdcee01e5a3a6092b50fd54b43f68994f0` with ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`. The profiled configuration SHA-256 is `7fb072bc6f8d0ea951f29b87279a21545957c5ca0b2d624c8840cd4e0431c73a` with Pack 19's plan.
- Pack 20: report SHA-256 `f65d4dc6eaf6c657cedc53de79122dadf3b4bdf9f7eeb0d9bb0b5544958dd584`, profiled partition summary SHA-256 `9cb32b4e4e86983a6937b4099fff54c19556a51d9c2c04f3ec0e5db9a1ea8916`, unprofiled partition summary SHA-256 `9245d59017d3673ea8ed08cee9ed208dc361308f3f85dcf9474b4bf6c5f48c73`, 44-file manifest SHA-256 `1689647bcb595aa9cc4a08f68cc508f63ca3a3cd5686d351633afd8e6b4ea848`.

## The three-server Qwen 3.6 35B split finished one warm turn in 18.56 s, 2026-12-29

**On the warm prompt, the browser finished 311 ms ahead of the solo CPU
process.** Pack 18 took 18,561 ms from approval to the final answer.
Pack 16's `llama-cli` process took 18,872 ms including the cost of
memory-mapping the model on each invocation. The CPU still decoded 3.02
times as fast (4.3 versus 1.425 tok/s). The split has yet to
[beat solo CPU offload](../../../README.md#project-goals) on sustained decode throughput.

Pack 18 used the same three Node servers, layer ranges and Doppler WS12b
source as Pack 17 below. Both `model.loadOptions` and `partitionRuntime`
now selected the same candidate kernel path. All 856 WGSL digest references
matched the source and entry points. The partition path used
`matmul_q4_0_tile64x128_bounded.wgsl` with 256 threads per workgroup for
all 81 prefill entries that differed in Pack 17.

Both 21-token answers matched the Pack 12 reference text verbatim. Delivered
rates include the wait for the first token. Decode rates cover the next 20.

| Turn | Time to first token | Total time | Delivered tok/s | Decode tok/s |
| --- | ---: | ---: | ---: | ---: |
| Cold (p1) | 103.08 s | 125.75 s | 0.167 | 0.882 |
| Warm (p2) | 4.53 s | 18.56 s | 1.131 | 1.425 |

On p2, Pack 15 took 3.03 times as long to deliver the first token (13.71 s).
Packs 15 and 17 took 1.94 and 1.15 times as long to finish (35.95 and
21.27 s). Pack 18 decoded at 1.59 and 1.18 times their respective rates.

**Where the warm turn spent time.** The `reploid.mesh.partition-summary/v2`
records show 4,088.50 ms across stages for the 74-token prompt. The stage
means for the 20 decode steps totaled 687.73 ms per token before rounding.

| Stage | Prompt (ms) | Mean decode (ms/token) | Decode range (ms) | Peak GPU buffers / cap |
| --- | ---: | ---: | ---: | ---: |
| 0, Linux Intel Vulkan | 1,426 | 100.89 | 93.20-126.44 | 6.68 / 8 GiB |
| 1, Windows Intel D3D12 | 1,252 | 325.14 | 98.71-758.73 | 6.78 / 8 GiB |
| 2, Windows AMD D3D12 | 1,411 | 261.69 | 87.39-616.43 | 5.32 / 6 GiB |

Payload uploads averaged 0.44 and 0.56 ms on stages 1 and 2. Stage 2
averaged 20.58 ms for logits readback and 4.30 ms for sampling. GPU
allocation counters stayed at 1,181, 1,244 and 4,324 during warm decode.
Submission waits ranged from 77.1 to 86.3 ms on Linux. On Windows they
varied by factors of 24 and 26. Possible explanations include synchronization
or memory residency stalls in the Windows graphics stack (Dawn, D3D12 and
WDDM). The trace cannot establish the cause or attribute the spikes to
on-demand expert gathering.

Adding each stage's rounded minimum gives 180.79 ms per token for execution
alone (5.53 tok/s) and 279.30 ms elapsed (3.58 tok/s). These estimates
combine independent minima that may have occurred on different tokens.

**Browser and safety checks.** Headless Chrome 146.0.7680.177 ran with
`--disable-gpu`. A recursive OPFS check found 0 B of weights. Direct LAN
UDP round trips were 3-6 ms. No stage rejected a GPU allocation. Windows
recorded no new GPU timeout resets and Linux had at least 7.85 GiB of RAM
available. Both browser summaries were complete. An optional command-line
request to the Node server failed because its temporary model directory
lacked `manifest.json`. Testing two physical phones over cellular networks
remains open.

**Reproduction pins and private evidence digests (Pack 18)**

- The run used local Reploid snapshot `79330de00b6b0be331d68d672ac1c3f5225b4781`. Only this evidence page differed from the Pack 17 commit. The model manifest, ordered plan and extracted Doppler source digests were unchanged.
- Synchronized configuration SHA-256 `4ae2ddbbc9924de8c5739cea302dd6016276b5500a0c0a1285e1138649a8a204`, partition summary SHA-256 `5eee37311d561818c798031cc023ed654228c717a4f7e0216e7afd1ec0361906`.
- Report SHA-256 `26529e74480a8f1e0e31ed1bceea00df5c8091b81fdf7713d0d6e99caddca4a6`, 19-file manifest SHA-256 `c33f494fa5e1d166540d6c5a484e2d6c33a04d5c33b9893f68f3306a72be150a`.

## A three-server Qwen 3.6 35B split finished the warm turn in 21.27 s, 2026-12-29

Pack 17 used Doppler's WS12b source for narrow subgroups. The partition
servers used the candidate's exact decode kernels and constants. For
prefill, `partitionRuntime` retained 81 entries for `matmul_q4_0_tile64.wgsl`
with 128 threads per workgroup. Separately, 227 partition digest strings
were stale. The original check covered only the kernel path under
`model.loadOptions`. Pack 18 above checked both paths.

The browser tab received the first token of the warm answer in 4.68 s and
the last in 21.27 s. Both 21-token answers matched the Pack 12 reference text verbatim.
Times start at approval. Delivered rates include the wait for the first
token. Decode rates cover the remaining 20 tokens.

| Turn | Time to first token | Total time | Delivered tok/s | Decode tok/s |
| --- | ---: | ---: | ---: | ---: |
| Cold (p1) | 108.74 s | 135.27 s | 0.155 | 0.754 |
| Warm (p2) | 4.68 s | 21.27 s | 0.987 | 1.206 |

On p2, Pack 15 took 2.93 times as long to deliver the first token (13.71 s)
and 1.69 times as long to finish (35.95 s). Those waits fell by 65.8% and
40.8% respectively. Delivered throughput rose 69.0% from 0.584 tok/s and
decode throughput rose 34.1% from 0.899 tok/s.

**The split still missed the [solo CPU offload goal](../../../README.md#project-goals).**
Pack 16's single CPU memory-mapped a local 20.84 GB GGUF on the 31.01 GiB
Linux computer. Its process finished p2 in 18.87 s and decoded at 4.3 tok/s,
3.57 times the split's rate. The browser's approval-to-completion time fell
from 1.90 to 1.13 times the CPU process time, leaving a 2.40 s gap.

**Browser and lifecycle.** Headless Chrome 146.0.7680.177 ran with
`--disable-gpu` and no WebSocket shim. WebRTC carried data directly over
LAN UDP to all three Node servers. Round trips were 2-6 ms on those direct
paths and 2-17 ms across all seven successful ICE pairs. A recursive OPFS check
found 0 B of weights and only a two-byte empty checkpoint index. The tab
recorded zero cache entries, weight requests or page errors.

The opaque approval dialog named all three recipients before sending the
prompt. Its measured background was `rgb(247, 249, 253)`. After **Stop**
during streaming, all stages settled in 1.68 s. The same processes then
answered `42` with the first token at 3.96 s and completion at 5.63 s.

| Stage | Device and API | Subgroup size | Layers inclusive | Peak GPU buffers | Cap |
| --- | --- | --- | --- | ---: | ---: |
| 0 | Linux Intel Gen12LP Vulkan | 8-32 | 0-13 | 6.68 GiB | 8.00 GiB |
| 1 | Windows Intel Xe2-LPG D3D12 | 16-32 | 14-28 | 6.78 GiB | 8.00 GiB |
| 2 | Windows AMD RDNA 3 D3D12 | 32-64 | 29-39 | 5.32 GiB | 6.00 GiB |

Stage 2 used `--prefill-token-chunk-size 4`. No stage rejected a GPU
allocation. Windows recorded no new GPU timeout resets (TDRs). Available
RAM on Linux reached a low of 7.81 GiB, above the 3.00 GiB watchdog floor.
A test with two physical phones over cellular networks remains open.

**Reproduction pins and private evidence digests (Pack 17)**

The summary's static `modelConfigSha256` field carried over Pack 15's value.
Staging verified the Pack 17 configuration below on each server. All
three live servers reported the same extracted Doppler source digest.

- Reploid `7c13a0117e37ec7c29d89d9f142b80e15e5e6a29` included the opaque approval dialog build `21fbf44ab8f4ea25a4e8ce73d47502701b0db4c5`.
- Doppler `08644cbebef4656ff17fc36610e132f5d10966c0`, runtime source SHA-256 `d60a31c58d85df4453870ff4efd856368087b22e239b048b40a53ff885ac8a41`, Pack 17 `config/model.json` SHA-256 `b222befb229a3dd3de33e19115cab2e0d93ee4ff76522dc3c1f93bd067e5b849`.
- Model manifest SHA-256 `ff94371d6acb342ffdfd6c78b2d30379d30124ac3684a4fcbf05db6c328ddfe2`, ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`.
- Report SHA-256 `d8fe944d15ddde40f668255930f215cdb05a070d67dcb41087a19f735ac63246`, 20-file manifest SHA-256 `2fef69cc345fa23108fd8cb560cfa0c8317acf84fa9d17822c1395ad6b3fe778`.

## One CPU ran Qwen 3.6 35B faster than the three-server split, 2026-12-29

The split missed the [goal of beating the best single-host CPU offload
baseline](../../../README.md#project-goals). On the second prompt, the Linux stage 0
computer alone finished in 18.87 s at 4.3 decode tok/s. The warm Pack 15
browser run took 35.95 s at 0.899 decode tok/s. The split took about 1.9
times as long and the CPU decoded about 4.8 times as fast.

The CPU timing covers the local process. The browser timing runs from
approval to the final answer. The browser stored 0 B of weights, with
7.07, 7.17 and 5.69 GB of shards on stages 0, 1 and 2 respectively.

**Solo CPU and Vulkan (control B).** The two successful runs used a local
20,836,243,072-byte Q4_0 GGUF and four threads in `llama-cli` b13358.
The CPU memory-mapped the file with `--device none -ngl 0 --no-repack --fit off`
and no `--mlock`. Available RAM was 15.5-15.8 GiB and the 2.00 GiB of swap
was nearly full. Neither Windows computer ran the GGUF baseline.

| Prompt | Wall time | Prompt tok/s | Decode tok/s | Peak RSS | Disk reads |
| --- | ---: | ---: | ---: | ---: | ---: |
| p1 | 31.49 s | 6.5 | 2.7 | 13.58 GiB | 29.14 GB |
| p2 | 18.87 s | 7.0 | 4.3 | 14.91 GiB | 22.18 GB |

Both raw answers matched the Pack 12 and 15 text verbatim. The JSON parser
included the `ftype : Q4_0` header in each answer and reported two false
mismatches. The Pack 12 whole-model reference times were 1.622 s and 1.607 s.

A watchdog stopped every run with default repacking and every Intel Vulkan
offload attempt (`-ngl 12` or `-ngl 99 --cpu-moe`) after 3.5-12.1 s when
available RAM fell below 3 GiB (exit 137).

**Solo WebGPU (control A).** The Node server's `models` check rejected
the full model (19,927,296,512 bytes of weights) on all three computers. It reported
`files exceed available RAM` on Linux and `files exceed host RAM` on both
Windows computers. Only Linux ran live whole-model loads. The stock kernel
required 32-lane subgroups and rejected Intel's `8..32` range after 18.14 s.
The portable loader reached layer 24 of 40 (numbered from 0) in 37.1 s before
the watchdog stopped it at 2,833,524 kB available (exit 137).

**Piece integrity (fault C).** In a separate copy of `shard_00010.bin`,
one byte of `blk.0.attn_norm.weight` changed from `0x00` to `0x01`.
Stage 0 reported `Acquired piece integrity mismatch` and entered the
`failed` phase 2.56 s after loading began. It never advertised a ready partition.
The cached original retained SHA-256 `a3857b4910867ded732f374873b1bcbb86f6ff5b6170e851357523a39fa54478`.

**Reproduction pins and private evidence digests (Pack 16)**

- The checkout started at `057f7c9a1b86797e44e1f8a69fff90d8273ada43` and ended at `21fbf44ab8f4ea25a4e8ce73d47502701b0db4c5`. The servers used Reploid `fc01e3f237b64270ac2928801cc109c6357235bc` and Doppler `db6f6b62f8bf26514b37f2330a6959dee6076e45`.
- Model manifest SHA-256 `ff94371d6acb342ffdfd6c78b2d30379d30124ac3684a4fcbf05db6c328ddfe2`, GGUF SHA-256 `52312daa5b2190c1f5723d33c3315c01c55af4206f6c6e6eb63f3d8dd52bb85e`.
- Report SHA-256 `5cfe9c0a8448a62328422929a758fcd6cc8311dafc5b678bda9d29cc064cc79f`, 20-file manifest SHA-256 `8f77f859179de990b5ab3f5fd1205980d910aa3047a2516e9958d0b8574120cb`.

## A browser tab asked three Node servers to run Qwen 3.6 35B, 2026-12-29

A Linux computer ran headless Chrome with the GPU disabled and stored no model
weights. In a private room on an operator-owned LAN, the permission dialog
named all three stages before the user chose **Allow once**. WebRTC ICE
statistics showed direct UDP traffic to each stage with round trips of 3-6 ms.
The browser used no WebSocket shim and blocked external HTTP requests.

Follow-up OS measurements showed 31.01 GiB of physical RAM on stage 0,
with about 15.5-15.6 GiB available while other services ran. The OS reported
15.68 GiB on stage 1 and 13.80 GiB on stage 2. Stage 0 used Linux Intel
Gen12LP Vulkan with an 8 GiB GPU buffer cap. Stages 1 and 2 ran Windows 11
D3D12 on Intel Xe-2LPG (8 GiB cap) and AMD RDNA 3 (6 GiB cap), respectively.
Stage 2 used four-token prefill chunks. The pinned Q4_0 manifest's 297 shards total 19,927,296,512
bytes (19.93 GB). The sealed report incorrectly lists 20.07 GB.

Both 21-token answers matched the visible text of the Pack 12 whole-model
reference exactly. Times start at approval. Delivered rates include the wait
for the first token. Decode rates count the remaining 20 tokens.

| Turn | Time to first token | Total time | Delivered tok/s | Decode tok/s |
| --- | ---: | ---: | ---: | ---: |
| Cold (p1) | 116.71 s | 139.04 s | 0.151 | 0.896 |
| Warm (p2) | 13.71 s | 35.95 s | 0.584 | 0.899 |

The warm turn took about 22.4 times as long as the same answer on one
computer with 122.8 GiB of usable RAM (1.61 s, 13.07 tok/s).

- In p3, all three stages settled 1,680 ms after the user pressed **Stop**
  during streaming. No process restarted.
- In p4, the same processes answered six times seven with `42`. The first
  token arrived in 10.76 s and the answer finished in 13.67 s.
- In p5, the operator killed stage 2 mid-stream. After 18.95 s the tab
  reported "Connection lost. Partial answer unverified." The attempt failed
  without a completion receipt. Both surviving stages settled with their
  original process IDs.

All five scenarios passed before the final storage assertion failed.
`10-pack15-summary.json` records `"ok": false` because the harness
required `opfsFiles === 0` but counted two directory handles from
`root.values()`. A separate inspection of the origin private file system
found an empty `doppler-models/` directory and a two-byte `{}` file at
`reploid-chat-checkpoints-v1/index.json`. The browser recorded zero weight
requests, zero cache entries and 0 B of stored weights.

This private LAN run does not qualify a public release. It did not test
cellular networks, NAT traversal or sessions on physical phones.

**Reproduction pins and private evidence digests (Pack 15)**

- Browser and proxy Reploid commit `77b6c34ab31610229a533d3593e095029788e79b`, tree `c40de1925a133417afc91700bb422a6d41be3f56`. The three servers reused the Pack 12 runtime below.
- Implementation receipt manifest SHA-256 `f8b44f70a155cda7751b627267c30b4c98ff4c972a1ebd7c76369226c8ca8a71`.
- Model manifest SHA-256 `ff94371d6acb342ffdfd6c78b2d30379d30124ac3684a4fcbf05db6c328ddfe2`, portable configuration SHA-256 `d12d7494481cd0d52d673fa8d9420c82b0852c6810effd188b8554083bf96ac0`, ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`.
- Report SHA-256 `34bc29d11aa2280ea7ca9fabb65f35cad333e54e4852448bcc83f5cf4de85d90`, 21-file manifest SHA-256 `f6f855770266032f32270b305c0280b2c20ef9009b1fa4588698efd74b7b0fef`.

## Three Node servers ran a portable Qwen 3.6 35B split, 2026-12-29

The three stages shared 19,927,296,512 bytes of Q4_0 weights across 297 shards
without shard overlap. The requester's default weights directory was empty.
A separate Linux AMD RDNA 3
computer with 122.8 GiB usable RAM ran the whole model for comparison. The
weights exceeded each stage's GPU buffer budget. These budgets do not measure
physical memory or rule out single-computer execution with paging.

| Stage | Device and API | Layers inclusive | GPU buffer cap | Peak buffer bytes |
| --- | --- | --- | --- | ---: |
| 0 | Linux Intel Gen12LP Vulkan | 0-13 | 8 GiB | 7,152,605,284 |
| 1 | Windows 11 Intel Xe-2LPG D3D12 | 14-28 | 8 GiB | 7,253,569,332 |
| 2 | Windows 11 AMD RDNA 3 D3D12 | 29-39 | 6 GiB | 5,714,285,288 |

Stage 2 used a four-token prefill chunk. The portable configuration used
manifest attention and native f16 KV storage. The earlier candidate required
32 subgroup lanes and could not run on the first device.

Both greedy split answers matched the whole model's visible text exactly.
Each whole-model reference recorded 39 input and 21 output tokens. The split
comparison covered text only.

| Turn | Visible answer | Whole model | Three stages |
| --- | --- | ---: | ---: |
| Cold | 17 times 23 is 391, and the capital of Portugal is Lisbon. | 1,622 ms | 142,781 ms |
| Warm after cancellation | 14 times 18 is 252, and the capital of Norway is Oslo. | 1,607 ms | 33,811 ms |

Between turns the requester interrupted a count after `1, 2, 3`. Each stage
settled with zero active requests, zero unsettled owners and two free slots.
The same processes served the warm turn. The cancellation record reports
11,464 ms elapsed, while its signal and settlement timestamps are 13,936 ms
apart. The discrepancy remains unresolved. Settlement gives no timing
guarantee for GPU termination.

This operator run used hosted signaling and direct WebRTC. The plaintext
route disclosed the prompt, activations and answer to the stages. The
wrong-token probe timed out reaching signaling after six seconds. It sent no
prompt and provides inconclusive evidence of credential enforcement.
This run does not qualify a signed release or the published npm package.

**Reproduction pins and private evidence digests (Pack 12)**

- Reploid commit `fc01e3f237b64270ac2928801cc109c6357235bc`, tree `1d9fcd5b601fa151209e424bd6f4b1711b8954cd`.
- Doppler commit `db6f6b62f8bf26514b37f2330a6959dee6076e45`, tree `3eb29205338163686820cd4f491dfaadec3bb6ea`, runtime source SHA-256 `151c56114eba117905caef257df60e8f7a2c06d712eb3659a6dd5d03b368f480`.
- Model manifest SHA-256 `ff94371d6acb342ffdfd6c78b2d30379d30124ac3684a4fcbf05db6c328ddfe2`, ordered plan SHA-256 `3933549e5129522f459b5d93d2aa297717f2b000dba13183271c9775b22a7ef6`.
- Portable configuration SHA-256 `d12d7494481cd0d52d673fa8d9420c82b0852c6810effd188b8554083bf96ac0`, nine-file manifest SHA-256 `1ef014204770e12ec700dadc1a1e2e526aa70d199b7155f20c5564d15a277667`.
- Report SHA-256 `72b44cce7b73672ac1252b8e5cc249eb8d3ebeae0885e514fb978335e9b94d7d`, 24-file manifest SHA-256 `df445f83958f11bf7042780dbe2bbea59be3da3b158dcb2a9cf56d8208f12273`.

## Whole-model 27B reference on Jupiter, 2026-12-29

Jupiter ran the whole 27B on `a4774a772` with Doppler 0.3.0. All five answers
matched the archived three-stage text exactly. Three [split answers](../../../reports/fleet-split/20261229/suby-venus-pluto-private-three-27b.json)
came from the scratch build. The fourth and the [answer with signaling down](../../../reports/fleet-split/20261229/suby-venus-pluto-introductions-27b.json)
came from `a4774a772`.

For each question, a second call to the same session produced the same text.
The [reference record](../../../reports/fleet-split/20261229/jupiter-whole-27b-reference.json)
includes prompt and output token IDs from those direct calls. The split runs
captured only visible text, so token-by-token agreement remains unverified.

## Three computers split the 27B, 2026-12-29

Suby (Linux), Venus and Pluto (Windows) ran the [three-stage plan](../../native-participant.json#named-catalog-plans)
with Doppler 0.3.0 in a private room with signaling. On `a4774a772` the three
computers used the same catalog. Pluto set a four-token prefill cap and lowered
its GPU buffer budget from 7 to 6 GiB. The answer gave both 315 and Rome in
64.512 s. All three stages released their reservations and stayed within budget.

The [run record](../../../reports/fleet-split/20261229/suby-venus-pluto-private-three-27b.json)
also covers an earlier scratch build. After cancellation all three stages
released their reservations within 1.631 s and served another answer without
restarting. When Pluto was killed mid-answer, the requester reported that
remote cleanup was unconfirmed. Only Pluto restarted. A fresh request succeeded
with one aborted identity check for Venus (stage 1, `c8ae4a12`).

On that scratch build, three answers matched the text from the best working
llama.cpp offload tested on Suby. Median times were 38.682 s split and 189.591 s
solo. Suby was a shared host with four standing services, 18,158 MiB (17.73 GiB)
available and full swap. The runtimes, quantizations and prompt templates differed.

## Doppler packed-experts retest, 2026-12-28

**The Windows failure at MXFP8 output 128 did not recur.** Reploid
`9c1086ded` ran the [same 79 files](../../examples/doppler-gpu-suites.json)
at Doppler `f139d0c57`, the next commit after [the failing
run](#the-79-file-doppler-suite-2026-12-27). All three systems passed
`inkling-packed-experts-physical`, including its new checks for finite
results at large inputs and propagation of NaN inputs.

| System | Passed without skips | Reported skips | Failed | Suite verdict |
| --- | ---: | ---: | ---: | --- |
| Linux, Vulkan, Radeon 8060S | 77 | 2 | 0 | `unverified` |
| Windows, Direct3D 12, Intel Arc 140V | 77 | 2 | 0 | `unverified` |
| macOS, Metal, Apple M6 | 79 | 0 | 0 | `passed` |

Only Metal passed the entire suite. Of 237 file results, 233 passed
without skips and four reported skipped work. On both Linux and Windows,
`attention-prefill-lanes` and `gated-delta-lanes-prefill` skipped GPU work
that requires a fixed subgroup size of 32.

Each row comes from a separate browser-initiated run. Offline verification
checked each signed report against its own plan hash saved before dispatch
and its complete log. In each run, the first acceptance reply was dropped
and the requester was killed after retry. A new tab resumed the same job.
Three identical sends produced one observed workspace per provider.

## The 79-file Doppler suite, 2026-12-27

**Only Metal passed the entire suite.** Reploid `e2c950415` ran the
[79-file inventory](../../examples/doppler-gpu-suites.json) at Doppler
`883f97d9c` with the provider's `webgpu` 0.6.2. Of 237 file results,
232 passed without skips, four reported skipped work and one failed.

| System | Passed without skips | Reported skips | Failed |
| --- | ---: | ---: | ---: |
| Linux, Vulkan, Radeon 8060S | 77 | 2 | 0 |
| Windows, Direct3D 12, Intel Arc 140V | 76 | 2 | 1 |
| macOS, Metal, Apple M6 | 79 | 0 | 0 |

On Linux and Windows, `attention-prefill-lanes` and
`gated-delta-lanes-prefill` skipped GPU work requiring a fixed subgroup
size of 32. Those skips made the Linux verdict `unverified` even though
all files exited successfully. On Windows, `inkling-packed-experts-physical` found a non-finite
MXFP8 mixture-of-experts output at index 128. Two separate runs of the
unchanged test reproduced it. An unsigned probe of the same driver returned
finite `tanh` results for 88 and -88, and NaN for 89 and -89.

All three systems passed both browser tests in their completed runs and
matched all 17,544 batched Q4 outputs. The new sampling test compared 1,666
draws on each GPU. The GPU and CPU chose different tokens near a sampling
boundary in 111 cases on Linux, 115 on Windows and 106 on macOS. All stayed
within the test's probability tolerance of 2 to the power of -22.

The table uses two signed reports. In an earlier attempt, an I/O monitor
cancelled the unfinished Linux and Windows slots. On the next run, Linux
and macOS finished before an existing service resumed GPU work on Linux.
The monitor cancelled the remaining Windows slot. Its partial log showed a
browser adapter request failure. A fresh Windows run completed all 79 files.
Only completed slots count above. Each browser run retried the same signed
jobs after lost acceptance replies and resumed after the requester process
was killed. Offline verification checked the separately saved plan hashes and
the full logs. A verified report can contain a failed or incomplete result.

## Doe on four GPUs, 2026-12-27

**All four providers passed in one signed report.** A browser started the
[Doe checks](../../native-participant.json#qualify-doe-on-linux-and-windows)
at Fawn `78c34c5e8f` with Reploid `e2c950415`. Each provider used the same
[policy](../../examples/fawn-gpu-suites.json). The results below count driver
submissions observed complete in the parity, binding-range and pipeline tests.

| System | Physical adapter | Parity | Binding ranges | Pipelines |
| --- | --- | ---: | ---: | ---: |
| Linux x64, Vulkan | Radeon 8060S | 9 of 9 | 4 of 4 | 2 of 2 |
| Linux arm64, Vulkan | NVIDIA Tegra Orin | 9 of 9 | 4 of 4 | 2 of 2 |
| Windows x64, D3D12 | Intel Arc 140V | 9 of 9 | 4 of 4 | 2 of 2 |
| Windows x64, D3D12 | Radeon 760M | 9 of 9 | 4 of 4 | 2 of 2 |

Each provider matched nine parity digests and four binding-range hashes over
4,096 bytes. All three pipeline tests passed on each. An earlier two-provider
trial found that Git 2.34 on Linux arm64 treated the linked checkout as bare.
Naming the working tree explicitly fixed checkout on the same computer.

The first response from each provider was dropped after acceptance. The tab
reloaded and the requester process was killed after retry. A new tab resumed
the original run. Each provider saw the same signed bytes, attempt and lease
epoch on all three sends. The observers saw one workspace per provider.
Offline verification checked the saved plan hash and all four original logs.
An altered log was rejected.

In a separate run on the Intel GPU, the browser cancelled the pipeline test
after its GPU receipt appeared while the child processes were still present.
The signed cancellation confirmed that the observed processes had ended and
the workspace was removed. It does not say when the GPU finished previously
submitted work. These runs relied on trusted code and owner-operated computers.

## First Chrome launch on Windows, 2026-12-26

The check runner set `LOCALAPPDATA` to a private path that did not yet exist.
On two Windows computers, all four first launches failed with that setup.
Creating the directory before checkout let all four fresh profiles open a
page. On one of those computers, Doppler `255bc4a7e`'s unchanged
`hyper-connection-rounding-browser` then passed in Chrome 159 with zero
mismatches in 771 branch and 3,084 inject comparisons. This isolated check was
unsigned. The signed suite result below still includes the launch failure and
the two skipped files on each AMD computer.

## The whole GPU suite, 2026-12-26

A browser asked three computers with one owner to run Doppler `255bc4a7e`.
Each ran the [same 78 files](https://github.com/clocksmith/reploid/blob/cf2130a5f63231724cb3fc2d5e3c94207b2bafa7/docs/examples/doppler-gpu-suites.json) with
Reploid `cf2130a5f` and the provider's `webgpu` 0.6.2. Each checked the
project's list before running `node tools/run-node-tests.js --suite gpu`.
The list included 55 native GPU tests, two browser tests and 21 reference or
selection tests. **Only macOS passed the whole suite.**

| System | Passed without skips | Reported skips | Failed |
| --- | ---: | ---: | ---: |
| Windows, Direct3D 12 | 75 | 2 | 1 |
| Linux, Vulkan | 75 | 2 | 1 |
| macOS, Metal | 78 | 0 | 0 |

Both AMD adapters reported subgroup sizes from 32 to 64. Two tests needed a
fixed size of 32 and skipped work on each machine. On Windows, Chrome exited
while launching `hyper-connection-rounding-browser`. On Linux,
`fused-matmul-q4-widetile-parity` reported about -0.25062 where it expected
0.02246 for the first output at M=4, N=257, K=256. All three machines reported
17,544 exact comparisons across the four batched Q4 kernels.

The first acknowledgment from each provider was deliberately dropped after
acceptance. The requester retried, the tab reloaded and the requester process
stopped during GPU work. The command line resumed the original run. Every
send to a given provider carried the same signed bytes, attempt and lease
epoch. Observers saw one workspace and one log per provider. Offline replay
against the original plan and logs confirmed the negative result. Reopening
the run in a browser returned the same report body.

In a separate Windows run at Doppler `26dbef272`, the command line started
the job and a browser resumed and cancelled it during GPU work. An outside
observer saw the tracked processes end before the signed cancellation and
the workspace absent on the next sample. The provider signed what it observed.
The signature identifies the provider. It cannot establish hardware integrity
or when the GPU stopped work already submitted.

## One commit on three computers, 2026-12-21

On 2026-12-21, between three computers with one owner, Reploid `6b50b615f`:

- **One commit passed on all three.** A Windows computer asked for Doppler `d40c43651`
  on itself (Direct3D 12), a Mac (Metal) and a Linux computer (Vulkan). Four GPU
  tests with known answers passed on each one's physical GPU, and the one signed
  report checks out with no network. The four were chosen after trying more on
  Windows: none needs the `shader-f16` feature. They are not Doppler's whole GPU
  suite. They used GPU modules already installed on each computer, not ones
  installed for the check.
- **It found real faults.** The run before that failed on Windows only, because
  Doppler's test launcher could not start a file there; that is fixed. Still open
  with that computer's Node module on Direct3D 12: it offers no `shader-f16`, some
  shaders do not compile, and one large test hung the GPU.
- **A cancel ends the work's processes.** On the Mac and on Linux, the asker left while
  the GPU was busy and the check went on. After `cancel`, readings from outside the
  check showed its processes and their use of the GPU gone before the signed answer.
  Linux was cancelled from another computer. On Windows the processes were seen to
  end; GPU use was not measured there. What became of work already submitted to a GPU
  is unknown.

## Signed jobs between two computers, 2026-12-21

The command is tested between processes with a synthetic model. On 2026-12-21 it also
ran between two computers: pairing, a signed job and its signed failure worked and the
provider opened its real GPU, but the model was refused there and no answer was
computed. A provider in a Chrome tab on the same computer as the asker was then tried:
pairing and the signed job worked, and the tab refused the model's first weight file for
the reason above. The job ended as failed, again with no answer.

The reason it names is in the guide, under
[Signed jobs between paired computers](../../native-participant.json#signed-jobs-between-paired-computers).

## Flash-Next with worker gathering, 2026-11-19

Checked on 2026-11-19 on one AMD host (Vulkan) with Qwen 3.8 Flash-Next in a private room, loopback signaling and
a connect-only requester over WebRTC using the Chat Completions adapter: the model opened in 6.3 to 7.0 s and
answered six requests, one of them with text identical to the earlier benchmark reference. That is a single-host
functional check with one requester, not qualification for public serving.

## The built package with an empty state folder, 2026-11-11

Checked: the built package
installs, and its three commands start through npm's links (help text and
argument expansion). On 2026-11-11 the package built from `65a2a7339`, run as
`reploid qwen-3-5-2b-q4k-ehaf16` (the 2B's name at the time) on one Linux x64 host (Intel integrated GPU,
Vulkan) with an empty state directory, filled the 2B from a public custody
supplier (919 verified pieces, 2,087,223,456 bytes, 504 s; no origin bytes),
became ready and answered one Chat Completions request through a separate
connect-only requester. That is a single-host functional check, not model
quality or throughput qualification.
