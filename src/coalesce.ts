export class Coalesced<Request> {
  readonly #run: (request: Request) => Promise<void>;
  readonly #merge: (waiting: Request, next: Request) => Request;
  #waiting: { request: Request } | null = null;
  #running = false;

  constructor(run: (request: Request) => Promise<void>, merge: (waiting: Request, next: Request) => Request) {
    this.#run = run;
    this.#merge = merge;
  }

  request(request: Request): void {
    this.#waiting = { request: this.#waiting === null ? request : this.#merge(this.#waiting.request, request) };
    if (!this.#running) void this.#drain();
  }

  get waiting(): Request | undefined {
    return this.#waiting?.request;
  }

  forget(): void {
    this.#waiting = null;
  }

  async #drain(): Promise<void> {
    this.#running = true;
    try {
      for (let next = this.#waiting; next !== null; next = this.#waiting) {
        this.#waiting = null;
        await this.#run(next.request);
      }
    } finally {
      this.#running = false;
    }
  }
}

export function anyRequest(): void {}

export function newest<Request>(_waiting: Request, next: Request): Request {
  return next;
}
