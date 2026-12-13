export class Coalesced<Request> {
  readonly #run: (request: Request) => Promise<void>;
  readonly #merge: (waiting: Request, next: Request) => Request;
  #waiting: { request: Request } | null = null;
  #running: { request: Request } | null = null;

  constructor(run: (request: Request) => Promise<void>, merge: (waiting: Request, next: Request) => Request) {
    this.#run = run;
    this.#merge = merge;
  }

  request(request: Request): void {
    this.#waiting = { request: this.#waiting === null ? request : this.#merge(this.#waiting.request, request) };
    if (this.#running === null) void this.#drain();
  }

  get superseded(): boolean {
    const running = this.#running;
    const waiting = this.#waiting;
    return running !== null && waiting !== null && this.#merge(running.request, waiting.request) !== running.request;
  }

  forget(): void {
    this.#waiting = null;
  }

  async #drain(): Promise<void> {
    try {
      for (let next = this.#waiting; next !== null; next = this.#waiting) {
        this.#waiting = null;
        this.#running = next;
        await this.#run(next.request);
      }
    } finally {
      this.#running = null;
    }
  }
}

export function anyRequest(): void {}

export function newest<Request>(_waiting: Request, next: Request): Request {
  return next;
}
