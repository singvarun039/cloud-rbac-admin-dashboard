// Shown while a lazily loaded page chunk is being fetched.
export default function PageFallback() {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-40 items-center justify-center p-6 text-sm text-muted-foreground"
    >
      Loading…
    </div>
  );
}
