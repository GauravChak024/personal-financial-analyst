// One chat turn: store the question, answer it from the cache or the agent, pass the events on, store the result.
import { todayIst } from '../lib/dates.js';
import { ValidationError, WorkerError } from '../lib/errors.js';
import { modelFor } from '../providers/targets.js';
import { createAnswerCache, unseenTurns } from './answer-cache.js';
import { createCompactor } from './compaction.js';
import { createEvidenceRepo } from './evidence.js';
import { createChatRepo } from './repo.js';
import { createTitleWriter } from './titles.js';
import { answerTrace } from './trace.js';
import { createTurnRecorder } from './turn-recorder.js';

const MAX_MESSAGE_CHARS = 4000;
const SLACK_MS = 60_000;   // on top of the agent's own limit: a cold model has to load first

/** The first words of the question: the title until a better one is written in the background. */
function autoTitle(text) {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= 60) return t;
  const cut = t.slice(0, 60);
  return `${cut.slice(0, cut.lastIndexOf(' ') > 30 ? cut.lastIndexOf(' ') : 60)}…`;
}

export function createChatService({ db, cfg, providers, gate, worker, memory = null, titleClient = null, now = () => Date.now() }) {
  const { chatToolCalls = 6, chatSeconds = 60, compactAtFraction = 0.6 } = cfg.budgets ?? {};
  const repo = createChatRepo(db);
  const titles = createTitleWriter({ repo, providers, gate, client: titleClient });
  const compactor = createCompactor({ providers, gate, worker, fraction: compactAtFraction });
  const evidence = createEvidenceRepo(db);
  const cache = createAnswerCache({ db, repo, evidence, enabled: cfg.chat?.answerCache ?? true });
  const turns = new Map();   // the turns running now: message id → { conversationId, rowsAllowed }
  repo.abortStale();

  /** Check a request. Returns null for an unknown conversation. */
  function begin(body = {}) {
    const message = typeof body.message === 'string' ? body.message.trim() : '';
    if (!message) throw new ValidationError('message: ask a question');
    if (message.length > MAX_MESSAGE_CHARS) throw new ValidationError(`message: at most ${MAX_MESSAGE_CHARS} characters`);
    const thinking = body.thinking ?? null;
    if (thinking !== null && typeof thinking !== 'boolean') throw new ValidationError('thinking: true, false or null');
    // A hosted question always starts a new conversation, so earlier answers never travel with it.
    if (body.hosted) return { conversation: null, message, thinking, target: modelFor(providers, 'escalation') };
    const conversation = body.conversation_id ? repo.getConversation(String(body.conversation_id)) : null;
    if (body.conversation_id && !conversation) return null;
    return { conversation, message, thinking, target: modelFor(providers, 'chat') };
  }

  /** Answer from the cache: the same events as a live answer, without a model. */
  function replay(stored, { conversation, answer }, emit) {
    const copy = cache.copyEvidence(stored, answer);
    emit({ type: 'route', skill: stored.skill, thinking: stored.thinking });
    for (const c of copy.tool_calls) {
      emit({ type: 'tool_call', id: c.id, name: c.name, args: c.args });
      emit({ type: 'tool_result', id: c.id, name: c.name, evidence_id: c.evidence_id, summary: c.summary });
    }
    emit({ type: 'final', answer: stored.content, evidence_ids: copy.evidence_ids, skill: stored.skill, model: stored.model,
      thinking: stored.thinking, budget_exhausted: false, data_left_laptop: false, cached: true });
    repo.finishMessage(answer.id, { ...stored, ...copy, data_left_laptop: false, cached_from: stored.cached_from ?? stored.id });
    const original = repo.getConversation(stored.conversation_id);
    if (original?.title_source === 'auto') repo.setAutoTitle(conversation.id, original.title);
  }

  /** What the agent gets for one question. */
  const agentRequest = ({ turn, conversation, answer, earlier }) => ({
    conversation_id: conversation.id, message_id: answer.id, message: turn.message, thinking: turn.thinking, llm: turn.target.llm,
    mcp: { url: `http://${cfg.app.host ?? '127.0.0.1'}:${cfg.app.port}/mcp`, headers: { 'x-pfa-conversation': conversation.id, 'x-pfa-message': answer.id } },
    budget: { tool_calls: chatToolCalls, seconds: chatSeconds },
    today: turn.today, memory: turn.memory,
    unseen: unseenTurns(earlier),   // answered from the cache, so the agent doesn't know about them
  });

  /** Ask the agent and pass its events on. Returns the error that ended the turn, if any. */
  async function askAgent(request, { target, rec, emit, signal }) {
    const timeout = AbortSignal.timeout(chatSeconds * 1000 + SLACK_MS);
    const either = signal ? AbortSignal.any([signal, timeout]) : timeout;
    try {
      if (!worker?.chat) throw new WorkerError('no chat agent is configured', 'worker_unavailable', 503);
      await gate.foreground(async () => {
        for await (const ev of worker.chat(request, { signal: either })) {
          const over = rec.add(ev);
          if (ev.type === 'trace') {
            const t = rec.state.traces.at(-1);
            repo.addTrace({ ...t, conversation_id: request.conversation_id, message_id: request.message_id, provider: target.provider.name });
          }
          emit(ev);
          if (over) break;
        }
      });
      return rec.state.error || rec.state.final ? null : { code: 'incomplete', message: 'the agent stopped without an answer' };
    } catch (e) {
      if (signal?.aborted) return null;
      if (timeout.aborted) return { code: 'timeout', message: `no answer within ${chatSeconds + SLACK_MS / 1000} s` };
      if (e instanceof WorkerError) return { code: e.code, message: e.message };
      console.error('chat:', e);
      return { code: 'internal', message: 'internal error' };
    }
  }

  /** Run a checked turn. emit(event) sends each event to the browser. Never throws. */
  async function run({ conversation: existing, message, thinking, target }, emit, signal) {
    const earlier = existing ? repo.messages(existing.id) : [];
    const conversation = existing ?? repo.createConversation({ title: autoTitle(message) });
    const question = repo.addMessage({ conversationId: conversation.id, role: 'user', content: message, thinkingRequested: thinking });
    const answer = repo.addMessage({ conversationId: conversation.id, role: 'assistant', status: 'streaming' });
    repo.touchConversation(conversation.id);
    emit({ type: 'conversation', id: conversation.id, title: conversation.title });
    emit({ type: 'message', user_message_id: question.id, message_id: answer.id });
    const outcome = (status) => ({ conversation_id: conversation.id, message_id: answer.id, status });

    // Memory facts are the user's own words, so an aggregates-only model doesn't get them.
    const turn = { message, thinking, target, today: todayIst(now()), memory: target.rowsAllowed ? memory?.forChat() ?? [] : [] };
    const context = earlier.length ? null : cache.context(turn);   // only a first question can be cached
    const stored = context && cache.find(turn, context);
    if (stored) {
      replay(stored, { conversation, answer }, emit);
      return outcome('done');
    }

    const rec = createTurnRecorder();
    turns.set(answer.id, { conversationId: conversation.id, rowsAllowed: target.rowsAllowed, started_at: new Date(now()).toISOString() });
    const error = await askAgent(agentRequest({ turn, conversation, answer, earlier }), { target, rec, emit, signal });
    turns.delete(answer.id);
    if (error) emit({ type: 'error', ...error });

    const status = signal?.aborted ? 'aborted' : error || rec.state.error ? 'error' : 'done';
    const finished = repo.finishMessage(answer.id, rec.result({ status, dataLeavesLaptop: target.dataLeavesLaptop, error }));
    repo.touchConversation(conversation.id);
    if (status !== 'done') return outcome(status);

    if (context) cache.store(turn, context, finished);
    const answers = repo.messages(conversation.id).filter((m) => m.role === 'assistant' && m.status === 'done');
    if (answers.length === 1) titles.afterFirstAnswer(conversation.id, message);
    memory?.afterAnswer({ conversationId: conversation.id, messageId: answer.id, message });
    compactor.afterAnswer(conversation.id);
    return outcome(status);
  }

  /** The hosted model for hard questions, if the user set one up. */
  function hosted() {
    const mapped = providers.roles().find((r) => r.role === 'escalation');
    return mapped ? { name: mapped.provider_name, model: mapped.model, privacy_mode: mapped.privacy_mode } : null;
  }

  return {
    begin, run, titles, compactor, repo,
    /** Every step behind one answer, on a common clock; null for an unknown message. */
    trace(messageId) {
      const message = repo.getMessage(messageId);
      return message?.role === 'assistant' ? answerTrace(message, repo.traces(messageId), evidence.forMessage(messageId)) : null;
    },
    /** For the MCP tools: may this running turn see individual rows? */
    turnPrivacy: (messageId) => turns.get(messageId) ?? null,
    status: () => ({ running: [...turns.entries()].map(([id, t]) => ({ message_id: id, ...t })), hosted: hosted(), gate: gate.status(),
      titles: titles.status(), compaction: compactor.status(), cache: cache.status() }),
  };
}
