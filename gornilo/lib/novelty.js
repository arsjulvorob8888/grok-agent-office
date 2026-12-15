// Близкие повторы уже сохранённых и архивных идей не попадают в очередь снова.

function tokens(text) {
  return new Set(
    String(text || '')
      .toLowerCase()
      .replace(/ё/g, 'е')
      .split(/[^a-zа-я0-9]+/i)
      .filter((word) => word.length > 2),
  );
}

function jaccard(left, right) {
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared / (left.size + right.size - shared);
}

function ideaText(idea) {
  return `${idea.title || ''} ${idea.essence || ''} ${idea.spark || ''} ${idea.reason || ''}`;
}

function isNearDuplicate(candidate, existing, threshold = 0.62) {
  const left = tokens(ideaText(candidate));
  if (left.size < 2) return false;
  return (existing || []).some((idea) => jaccard(left, tokens(ideaText(idea))) >= threshold);
}

module.exports = { tokens, jaccard, isNearDuplicate };
