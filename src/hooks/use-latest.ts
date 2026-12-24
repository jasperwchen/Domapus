import { useRef } from "react";

/** The newest value for callbacks that outlive the render that made them. */
export function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}
