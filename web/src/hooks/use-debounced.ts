import { useEffect, useState } from 'react'

// The value once it stops changing for `ms`: a search is sent after the typing, not at each key
// (useDeferredValue only delays the rendering). An emptied field applies at once.
export function useDebounced<T>(value: T, ms = 250) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), value ? ms : 0)
    return () => clearTimeout(timer)
  }, [value, ms])
  return debounced
}
