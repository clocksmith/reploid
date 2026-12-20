/** The visible answer has to be present and bounded before accepting a remote result. */
export function requirePeerAnswerText(result, maximumCharacters) {
  if (typeof result?.content !== 'string') throw new Error('The answering computer returned an invalid text result.');
  if (result.content.length > maximumCharacters) throw new Error('The answer exceeded the text size limit.');
  if (!result.content.trim()) {
    const completion = result.completion ?? result.evidence?.output?.completion;
    throw new Error(completion?.stopReason === 'max-tokens'
      ? 'The model reached its answer limit before producing visible text.'
      : 'The model returned no visible answer.');
  }
  return true;
}
