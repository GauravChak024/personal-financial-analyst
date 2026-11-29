// The agent's event stream: one JSON object per line.

function parse(line) {
  try {
    const ev = JSON.parse(line);
    if (typeof ev?.type === 'string') return ev;
  } catch { /* not JSON: reported below */ }
  return { type: 'error', code: 'bad_event', message: 'the agent sent an event Node could not read' };
}

export async function* readNdjson(body) {
  const decoder = new TextDecoder();
  let buf = '';
  for await (const chunk of body) {
    buf += decoder.decode(chunk, { stream: true });
    const lines = buf.split('\n');
    buf = lines.pop();
    for (const line of lines) if (line.trim()) yield parse(line);
  }
  buf += decoder.decode();
  if (buf.trim()) yield parse(buf);
}
