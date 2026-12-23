/** The wordmark: a folded sticky note and the name. */
export function Logo() {
  return (
    <span className="logo">
      <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
        <path d="M2 2H26V18L18 26H2Z" fill="#c5ee5a" />
        <path d="M26 18L18 26V18Z" fill="#96bd33" />
      </svg>
      Mirro
    </span>
  );
}
