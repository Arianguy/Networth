export async function api(path, method = 'GET', body) {
  const response = await fetch(path, { method, ...(body && { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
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
