export function tailString(s, max) {
  if (s.length <= max) return s;
  return s.slice(-max);
}

export function sseWrite(res, obj) {
  res.write(`data: ${JSON.stringify(obj)}\n\n`);
}
