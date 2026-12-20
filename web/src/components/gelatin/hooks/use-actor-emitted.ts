"use client";

import { useEffect, useEffectEvent } from "react";

type Emitter<Type extends string, Emitted> = Readonly<{
  on: (type: Type, handler: (event: Emitted) => void) => Readonly<{ unsubscribe: () => void }>;
}>;

export function useActorEmitted<Type extends string, Emitted>(
  actor: Emitter<Type, Emitted>,
  type: Type,
  handler: (event: Emitted) => void,
) {
  const run = useEffectEvent(handler);
  useEffect(() => {
    const subscription = actor.on(type, (event) => {
      run(event);
    });
    return () => {
      subscription.unsubscribe();
    };
  }, [actor, type]);
}
