import type {Job, SuWifiRuntime, Ticket} from '../runtime/contracts.ts';

export class RequestCoordinator {
  private runtime: SuWifiRuntime;
  private adapterGuid: string | null = null;
  private generation = 0;
  private seq = new Map<Job, number>();
  private pending = new Map<Job, {ticket: Ticket; controller: AbortController}>();
  private disposed = false;

  constructor(runtime: SuWifiRuntime) {
    this.runtime = runtime;
  }

  reset(adapterGuid: string | null) {
    this.generation++;
    this.adapterGuid = adapterGuid;
    for (const job of this.pending.keys()) this.cancel(job);
    return this.generation;
  }

  running(job: Job) {
    return this.pending.has(job);
  }

  accepts(ticket: Ticket) {
    const current = this.pending.get(ticket.job);
    return !this.disposed && ticket.adapterGuid === this.adapterGuid && ticket.generation === this.generation &&
      current?.ticket.seq === ticket.seq && !current.controller.signal.aborted;
  }

  cancel(job: Job) {
    const request = this.pending.get(job);
    if (!request) return;
    this.pending.delete(job);
    request.controller.abort();
    void this.runtime.cancel(request.ticket).catch(() => {});
  }

  async run<T>(
    job: Job,
    work: (ticket: Ticket, signal: AbortSignal) => Promise<T>,
    success: (value: T, ticket: Ticket) => void,
    failure: (error: unknown) => void,
    finish?: () => void,
  ): Promise<void> {
    if (this.disposed) return;
    this.cancel(job);
    const seq = (this.seq.get(job) ?? 0) + 1;
    this.seq.set(job, seq);
    const ticket = {job, adapterGuid: this.adapterGuid, generation: this.generation, seq};
    const controller = new AbortController();
    this.pending.set(job, {ticket, controller});
    try {
      const value = await work(ticket, controller.signal);
      if (this.accepts(ticket)) success(value, ticket);
    } catch (error) {
      if (this.accepts(ticket)) failure(error);
    } finally {
      if (this.accepts(ticket)) {
        this.pending.delete(job);
        finish?.();
      }
    }
  }

  dispose() {
    this.disposed = true;
    this.reset(null);
  }
}
