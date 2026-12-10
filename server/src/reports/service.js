// Writes a year review section by section: run the tools, have the worker write, save. Can be cancelled and resumed.
import { checkTaxYear } from '../lib/dates.js';
import { ValidationError } from '../lib/errors.js';
import { modelFor } from '../providers/targets.js';
import { assemble, compact, sectionsFor } from './sections.js';

const iso = () => new Date().toISOString();

/** tools: createFinanceTools(); client: createReportWriterClient() (null: writing fails with a clear error). */
export function createReportService({ repo, tools, gate = null, providers, worker, log = console }) {
  let current = null;   // { id, controller } of the report being worked on
  let draining = null;
  const isCancelled = (id) => repo.status(id) === 'cancelled';

  async function engines(sec) {
    const results = [];
    for (const c of sec.calls) results.push(await tools.call(c.tool, c.args, { client: 'agent', rowsAllowed: true }));
    sec.evidence_ids = results.map((r) => r.evidence_id).filter(Boolean);
    const ok = results.filter((r) => !r.error);
    if (!ok.length) {
      sec.markdown = `Not available: ${results[0]?.error ?? 'no result'}.`;
      sec.unavailable = true;
      sec.done = true;
      return;
    }
    sec.facts = ok.map(({ evidence_id: _e, ...r }) => compact(r));
  }

  async function runOne(report) {
    const { id } = report;
    const controller = new AbortController();
    current = { id, controller };
    const sections = report.sections;
    const save = (fields = {}) => repo.update(id, { sections, progress: Math.round((sections.filter((s) => s.done).length / sections.length) * 99), ...fields });
    repo.update(id, { status: 'running', started_at: report.started_at ?? iso(), stage: report.status === 'running' ? 'resuming' : 'starting' });
    try {
      for (const sec of sections) {
        if (sec.done) continue;
        if (isCancelled(id)) return;
        if (!sec.facts) {
          repo.update(id, { stage: `${sec.title}: calculating` });
          await engines(sec);
          save();
          if (sec.done) continue;
        }
        await gate?.whenIdle();
        if (isCancelled(id)) return;
        const { llm } = modelFor(providers, 'deep_job', { rows: true });
        repo.update(id, { stage: `${sec.title}: writing`, model: llm.model });
        const started = Date.now();
        const out = await worker.writeSection({ tax_year: report.tax_year, key: sec.key, title: sec.title, facts: { results: sec.facts }, llm },
          { signal: controller.signal });
        Object.assign(sec, { markdown: out.markdown, removed: out.removed ?? [], repaired: !!out.repaired, ms: Date.now() - started, done: true });
        save();
      }
      if (isCancelled(id)) return;
      repo.update(id, { status: 'done', progress: 100, stage: 'done', report_md: assemble(report, sections), finished_at: iso() });
    } catch (e) {
      if (controller.signal.aborted || isCancelled(id)) return;
      log.error?.('report:', e.message);
      repo.update(id, { status: 'failed', stage: 'failed', error: e.message, finished_at: iso() });
    } finally {
      current = null;
    }
  }

  /** Work through queued reports (and one left running by a stopped server) one at a time. */
  function drain() {
    if (draining) return draining;
    const work = async () => { for (let r = repo.next(); r; r = repo.next()) await runOne(r); };
    // .finally runs after the assignment even when there is nothing to do (a try/finally inside an async function
    // with no await would clear `draining` before it is set, leaving it set for good).
    draining = work().finally(() => { draining = null; });
    return draining;
  }

  return {
    start(taxYear) {
      const year = checkTaxYear(taxYear);
      const report = repo.create(year, sectionsFor(year).map((s) => ({ ...s, done: false })));
      queueMicrotask(() => drain());
      return report;
    },
    cancel(id) {
      const status = repo.status(id);
      if (status === null) return null;
      if (status !== 'queued' && status !== 'running') throw new ValidationError(`this report is ${status}; only a queued or running one can be cancelled`);
      repo.update(id, { status: 'cancelled', stage: 'cancelled', finished_at: iso() });
      if (current?.id === id) current.controller.abort(new Error('cancelled'));
      return repo.get(id);
    },
    remove(id) {
      if (current?.id === id) this.cancel(id);
      return repo.remove(id);
    },
    resume: () => drain(),
    idle: () => draining ?? Promise.resolve(),
    status: () => ({ running: current?.id ?? null, enabled: !!worker?.writeSection }),
  };
}
