// /api/chat (a stream of events), /api/conversations and /api/evidence.
import { Router } from 'express';
import { found } from '../http/errors.js';
import { ValidationError } from '../lib/errors.js';

const PING_MS = 15_000;   // keeps a quiet stream open

function conversationPatch(body = {}) {
  const out = {};
  if (body.title !== undefined) {
    if (typeof body.title !== 'string' || !body.title.trim() || body.title.length > 120) throw new ValidationError('title: 1–120 characters');
    out.title = body.title.trim();
  }
  if (body.pinned !== undefined) {
    if (typeof body.pinned !== 'boolean') throw new ValidationError('pinned: true or false');
    out.pinned = body.pinned;
  }
  return out;
}

export function chatRouter({ chat, evidence }) {
  const r = Router();
  const { repo } = chat;

  r.post('/chat', async (req, res) => {
    const turn = found(chat.begin(req.body), 'conversation not found');
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.flushHeaders();
    const ac = new AbortController();
    res.on('close', () => { if (!res.writableFinished) ac.abort(new Error('the browser closed the stream')); });
    const send = (ev) => { if (!res.writableEnded && !res.destroyed) res.write(`data: ${JSON.stringify(ev)}\n\n`); };
    const ping = setInterval(() => { if (!res.writableEnded) res.write(': ping\n\n'); }, PING_MS);
    try {
      await chat.run(turn, send, ac.signal);
    } finally {
      clearInterval(ping);
      if (!res.writableEnded) res.end();
    }
  });

  r.get('/chat/status', (_req, res) => res.json(chat.status()));

  r.get('/conversations', (req, res) => {
    const q = typeof req.query.q === 'string' && req.query.q.trim() ? req.query.q.slice(0, 200) : null;
    res.json(repo.listConversations({ q }));
  });
  r.post('/conversations', (req, res) => {
    const { title } = conversationPatch(req.body);
    res.status(201).json(repo.createConversation(title ? { title, titleSource: 'user' } : {}));
  });
  const conversation = (req) => found(repo.getConversation(req.params.id), 'conversation not found');
  r.patch('/conversations/:id', (req, res) => res.json(repo.updateConversation(conversation(req).id, conversationPatch(req.body))));
  r.delete('/conversations/:id', (req, res) => { repo.deleteConversation(conversation(req).id); res.status(204).end(); });
  r.get('/conversations/:id/messages', (req, res) => {
    const c = conversation(req);
    res.json({ conversation: c, messages: repo.messages(c.id) });
  });
  r.get('/messages/:id/trace', (req, res) => res.json(found(chat.trace(req.params.id), 'no such answer')));
  r.get('/evidence/:id', (req, res) => res.json(found(evidence.get(req.params.id), 'evidence not found')));
  return r;
}
