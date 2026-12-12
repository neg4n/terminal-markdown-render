const KEPT_OTHERS = 4;

interface AnswersOfFile<Answer> {
  navigation: number;
  first: Map<number, Answer>;
  latest: Map<number, Answer>;
}

export interface TakenAnswers<Answer> {
  stamped(generation: number): Answer | undefined;
}

export class ServedAnswers<Answer> {
  readonly #byFile = new Map<string, AnswersOfFile<Answer>>();

  remember(file: string, generation: number, answer: Answer, navigation: number): void {
    const answers = this.#byFile.get(file);
    if (!answers || answers.navigation !== navigation) {
      const first = answers?.first ?? new Map<number, Answer>();
      first.set(generation, answer);
      this.#byFile.set(file, { navigation, first, latest: answers?.latest ?? new Map<number, Answer>() });
      return;
    }
    answers.latest.set(generation, answer);
    for (const oldest of answers.latest.keys()) {
      if (answers.latest.size <= KEPT_OTHERS) break;
      answers.latest.delete(oldest);
    }
  }

  take(file: string | null): TakenAnswers<Answer> {
    const answers = file === null ? undefined : this.#byFile.get(file);
    this.#byFile.clear();
    return { stamped: (generation) => answers?.first.get(generation) ?? answers?.latest.get(generation) };
  }
}
