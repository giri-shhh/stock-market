export function Skeleton({ width, height }: { width: string; height?: string }) {
  return <span className="mp-skeleton" style={{ width, height }} aria-hidden="true" />;
}
