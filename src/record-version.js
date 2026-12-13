export function parseRecordVersion(request) {
  const match = /^"([1-9]\d*)"$/.exec(request.headers.get('If-Match') ?? '');
  const version = Number(match?.[1]);
  return Number.isSafeInteger(version) ? version : null;
}
