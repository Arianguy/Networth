export async function api(path, method = 'GET', body, version) {
  const headers = new Headers();
  if (body) headers.set('Content-Type', 'application/json');
  if (version != null) headers.set('If-Match', '"' + version + '"');
  const response = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  if (response.redirected || response.status === 401) throw new Error('Your session has expired. Reload the page to sign in.');
  if (!response.headers.get('content-type')?.includes('application/json')) throw new Error('The server returned an unexpected response.');
  const data = await response.json();
  if (!response.ok) {
    const error = new Error(data.error || 'The request failed.');
    error.status = response.status;
    throw error;
  }
  return data;
}
