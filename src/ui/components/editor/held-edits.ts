import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";

/**
 * Edits that fields hold back before reporting them: the rich text editor
 * reports what is typed after a pause, so an edit can be on screen while
 * the form still has the text before it. The entry editor takes them in
 * before it saves, hands an entry over to its new address or says there
 * is nothing unsaved.
 */
interface HeldEdits {
  /**
   * Adds a field that holds edits back: `flush` reports a held one now,
   * `holding` says whether there is one. Returns `changed`, to call when
   * `holding` may have changed, and `release`, for when the field goes.
   */
  hold(field: { flush(): void; holding(): boolean }): {
    changed(): void;
    release(): void;
  };
  /** Has every field report what it holds. */
  flushAll: () => void;
}

const HeldEditsContext = createContext<HeldEdits | null>(null);
export const HeldEditsProvider = HeldEditsContext.Provider;

interface Field {
  flush(): void;
  holding(): boolean;
}

/**
 * The form's side: the context to provide, whether any field holds an
 * edit back, and `flushAll`, which has every field report what it holds.
 */
export function useHeldEdits() {
  const fields = useRef(new Set<Field>());
  const [holding, setHolding] = useState(false);
  const update = useCallback(() => {
    setHolding([...fields.current].some((f) => f.holding()));
  }, []);
  const flushAll = useCallback(() => {
    // A field inside another (a Markdown prop of a component in the body)
    // reports into it, which then holds that edit: go round until none do.
    for (let round = 0; round < 10; round++) {
      const held = [...fields.current].filter((f) => f.holding());
      if (!held.length) break;
      for (const f of held) f.flush();
    }
    update();
  }, [update]);
  const value = useMemo<HeldEdits>(
    () => ({
      hold(field) {
        fields.current.add(field);
        return {
          changed: update,
          release() {
            fields.current.delete(field);
            update();
          },
        };
      },
      flushAll,
    }),
    [update, flushAll],
  );
  return { value, holding, flushAll };
}

const noop = () => {};

/**
 * Has the form's fields report what they hold (nothing outside a form):
 * for a field about to take away the fields inside it, which can no longer
 * report into it once they are gone.
 */
export function useFlushHeld(): () => void {
  return useContext(HeldEditsContext)?.flushAll ?? noop;
}

/**
 * The field's side: registers `flush` and `holding` with the form, if the
 * field is in one, and reports a held edit on unmount rather than drop it.
 * Returns `changed`, to call when the field starts or stops holding one.
 */
export function useHold(flush: () => void, holding: () => boolean) {
  const form = useContext(HeldEditsContext);
  const latest = useRef({ flush, holding });
  latest.current = { flush, holding };
  const handle = useRef<{ changed(): void } | null>(null);
  useEffect(() => {
    const registered = form?.hold({
      flush: () => latest.current.flush(),
      holding: () => latest.current.holding(),
    });
    handle.current = registered ?? null;
    return () => {
      if (latest.current.holding()) latest.current.flush();
      registered?.release();
      handle.current = null;
    };
  }, [form]);
  return useCallback(() => handle.current?.changed(), []);
}
