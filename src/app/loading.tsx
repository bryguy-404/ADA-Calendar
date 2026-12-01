/** Keep async workspace content inside its own streaming/hydration boundary. */
export default function Loading() {
  return (
    <main className="calendar-loading">
      <p className="eyebrow">ADA CALENDAR</p>
      <p role="status">Loading your calendar…</p>
    </main>
  );
}
