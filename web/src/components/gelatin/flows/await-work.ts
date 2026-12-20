import { fromPromise } from "xstate";

export type Work = (() => PromiseLike<void>) | null;

export const awaitWork = fromPromise<void, Work>(async ({ input }) => {
  if (input !== null) {
    await input();
  }
});
