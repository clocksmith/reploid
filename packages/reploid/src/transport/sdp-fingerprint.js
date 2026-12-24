/** The one certificate a description names, or null: a second one, or one under another hash, could be the one in use. */
export const fingerprint = description => {
  const values = [...new Set((description?.sdp || '').split(/\r?\n/)
    .filter(line => /^a=fingerprint:/i.test(line)).map(line => line.slice(14).trim().toLowerCase()))];
  return values.length === 1 && /^sha-256 (?:[a-f0-9]{2}:){31}[a-f0-9]{2}$/.test(values[0]) ? values[0] : null;
};
