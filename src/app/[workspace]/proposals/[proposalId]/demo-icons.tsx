const paths = {
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3",
  warn: "M12 3 2 21h20L12 3zM12 9v5M12 17v1",
  check: "m5 12 4 4L19 6",
  download: "M4 16v4h16v-4M12 4v12M7 11l5 5 5-5",
  mail: "M3 5h18v14H3zM3 7l9 6 9-6",
  file: "M6 3h8l4 4v14H6zM14 3v5h4M9 12h6M9 16h6",
} as const;

export function DemoIcon({ name }: { name: keyof typeof paths }) {
  return <svg className="demo-glyph" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true"><path d={paths[name]} /></svg>;
}
