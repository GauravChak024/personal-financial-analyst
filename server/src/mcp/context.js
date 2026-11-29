// Who is calling the tools. Our agent's calls follow the running question's privacy; any other client gets totals only.
// This is a policy, not a lock: the lock is the localhost check in http/security.js.

const header = (req, name) => {
  const v = req.headers[name];
  return typeof v === 'string' && /^[\w-]{1,80}$/.test(v) ? v : null;
};

export function requestContext(req, { turnPrivacy = () => null, outsideClientsGetRows = false } = {}) {
  const conversationId = header(req, 'x-pfa-conversation');
  const messageId = header(req, 'x-pfa-message');
  if (!conversationId && !messageId) {
    return { conversationId: null, messageId: null, client: 'outside', rowsAllowed: !!outsideClientsGetRows };
  }
  const turn = messageId ? turnPrivacy(messageId) : null;
  return { conversationId, messageId, client: 'agent', rowsAllowed: turn ? turn.rowsAllowed !== false : true };
}
