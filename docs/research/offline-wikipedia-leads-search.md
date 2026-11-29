# Offline Wikipedia-leads search: experiment contract

**Status:** choices recorded; not frozen until the remaining items below are filled in. No corpus, question set,
code or result exists.

## Question

Does searching a small Wikipedia index inside an ordinary Reploid tab, with no network request, make
answers from the smallest chat model materially better?

## Scope

In: local search in a tab, its effect on answers, and one offline phone demonstration.

Out: peer-executed search, shard signing and distribution, model-initiated search, live web and product
UI. A local miss never falls back to another route. Passing decides only whether that work is worth
proposing.

## Arms

All arms use the same model, `qwen-3-5-0-8b-q4k-ef16-af32-vf16`, at one pinned identity, with the same
deterministic generation settings, question wording and permission to answer "I don't know".

| Arm | Passages given to the model |
| --- | --- |
| 1. No retrieval | None |
| 2. BM25 | Top passages from a tuned BM25 ranker |
| 3. Proposed ranker | Top passages from the proposed ranker |

Arms 2 and 3 use the same corpus, passage count and context budget, and may tune only on the tuning set.

## Corpus

- English Wikipedia lead sections from one pinned snapshot.
- Articles are chosen by a rule written before any question is seen.
- Everything a tab must download to search, text and index together, is at most 150 MB. This is a
  ceiling, not a target.
- Each passage keeps its article title, link and revision. Attribution and share-alike duties are
  reviewed before anything is published.
- Articles are assigned to shards at random. Shards are fetched by manifest hash, all of them or in an
  order that does not depend on the question.
- The corpus is hashed before any question is sampled.

## Questions

- Sampled from Natural Questions after the corpus is hashed: 1,000 held-out questions and a separate
  tuning set, each hashed.
- Answerability is labelled against the exact lead text shipped. An answer found elsewhere in the
  article does not count as covered.
- Questions the leads cannot answer stay in every overall result.
- Natural Questions is several years old. The snapshot matches its 2018-19 period if one is available;
  otherwise a current snapshot is pinned and time-dependent questions are dropped by a rule written
  before any scoring.

Sample size: if two arms disagree on 20% of questions, detecting a 5-point difference with 80% power
needs about 620 pairs; at 30%, about 930. With 1,000 pairs and 25% disagreement, a true gain of 5 points
meets a 5-point estimate only about half the time; about 6.3 points meets it about 80% of the time.

## Measures

- **Correct:** the answer matches a reference answer. Graders do not see which arm produced it and use
  the same rules for every arm.
- **Confidently wrong:** any incorrect answer other than "I don't know".
- **Supported:** for a correct answer from arm 2 or 3, the cited passage states it. Arm 1 cites nothing
  and has no support score.
- **Answer in text:** for a covered question, a retrieved passage contains the answer.
- **Warm search time:** from query to ranked passages with the index loaded, outside the main thread.
  Cold start is reported separately.

## Gates

The experiment passes for an arm (2 or 3) only if every gate holds on the held-out set.

| Gate | Requirement |
| --- | --- |
| Accuracy | At least 5 percentage points above arm 1 over all questions, and the paired 95% interval is above zero |
| Wrong answers | Confidently wrong rate at most 2 percentage points above arm 1; its interval is reported |
| Citation support | At least 90% of correct answers supported |
| Speed | Warm search at most 300 ms at the 95th percentile on a named mid-range phone |
| Size | At most 150 MB |
| Privacy | Zero network requests during search and answer |

A ranking improvement is claimed only if arm 3's accuracy exceeds arm 2's with a paired 95% interval
above zero. If arm 2 passes and arm 3 does not beat it, arm 2 is the result.

Coverage is measured before any model is scored. If fewer than 30% of held-out questions are covered, a
5-point overall gain needs about 17 points or more on the covered ones: stop and issue a new contract
version instead of adjusting a gate.

## Order

1. Fill in the remaining items below. The owner signs this version; it is then frozen.
2. Build and hash the corpus.
3. Sample, label, split and hash the questions.
4. Report coverage and apply the stop rule.
5. Tune arms 2 and 3 on the tuning set only.
6. Score all three arms once on the held-out set and publish every result, including failures.
7. Run the phone demonstration.

Any change after step 1 is a new version with its reason. Held-out questions already scored are not
reused.

## Phone demonstration

In a Reploid tab that is already open, with the model and one shard already stored: disconnect the
phone, ask a question not used in tuning, and get a cited answer. A request log shows zero requests.
Opening the site while offline is not part of this test.

## What a pass would not show

- That the index is complete, current or true. Whoever builds it decides what it contains.
- That it works beyond these questions, or replaces general web search.
- Anything about peers. A signed passage can show that it belongs to a pinned index; it cannot show that
  a peer returned the best matches.

## Choices

| Item | Choice |
| --- | --- |
| Snapshot | The 2018-19 period if available; otherwise a pinned current one with the rule above |
| Speed-test device | The owner's Android phone in Chrome; record exact model, memory, Chrome version, cold and warm runs |
| Grading | Reference match, then two blind graders and a tie-breaker for the rest |
| Numbers | 1,000 held-out questions, 5-point accuracy gain, 90% citation support, 2-point wrong-answer cap, 30% coverage stop rule |
| Licence review | Required before publishing any corpus or index |

## Remaining before freezing

- The exact snapshot. Proposed: `enwiki-20181220-pages-articles.xml.bz2` from archive.org, 15.71 GB, SHA-1
  `23a1328c9adf4a624fdc61ad4ea060de96fd7d3f`.
- The article rule. Proposed: main-namespace articles that are not redirects or disambiguation pages and have
  lead prose, ordered by how many articles link to them in that dump, counting links to their redirects, then
  by lowest page id; take the longest prefix whose whole index is at most 150 MB, to within 100 articles.
- The exact phone, entered from the device.

Passage count and context budget are set on the tuning set, then fixed for both retrieval arms. The
proposed ranker is described in writing before step 5.
